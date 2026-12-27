import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath } from 'next/cache'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { logAdminAction } from '@/lib/admin-action'
import { requireSuperAdmin } from '@/lib/admin-auth'
import { draftProblems } from '@/lib/seo/blocks'
import { staticBlogSlugs } from '@/lib/seo/static-pages'
import { getSeoCaller, NEEDS_SEO_MIGRATION, SEO_SCHEMA, seoSchemaVersion, seoUnauthorized } from '@/lib/seo/server'
import { briefClaimError } from '@/lib/seo/brief-claims'
import { awayRefusal } from '@/lib/away/server'
import { closeBlogDraftItems } from '@/lib/seo/blog-migration-server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

// POST /api/admin/seo/drafts/[id]/publish (super admin only)
// The only way a database post goes live. No agent key reaches this route
// (no scope names it). seo_publish_post() allows 3 posts in 7 days, sets
// the brief to published; then the post, the blog index and the sitemap
// are refreshed at once. From schema 12 (seo_brief_claims_migration.sql)
// the body may carry {version}: the draft version the person reviewed; a
// draft changed since answers 409. The brief must be drafted and approved,
// and a second publish answers the published URL, changing nothing.
export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  const denied = requireSuperAdmin(request)
  if (denied) {return denied}
  const caller = getSeoCaller(request)
  if (!caller || caller.isAgent) {return seoUnauthorized()}

  try {
    const supabase = createServerSupabase()
    const schema = await seoSchemaVersion(supabase)
    if (schema < 1) {return NextResponse.json(NEEDS_SEO_MIGRATION, { status: 409 })}
    const body = (await request.json().catch(() => null)) as { version?: unknown } | null
    const reviewed = typeof body?.version === 'number' && Number.isInteger(body.version) && body.version > 0 ? body.version : null
    const { data: post, error: postError } = await supabase.from('blog_posts').select('id, slug, title, description, meta_title, excerpt, body, status').eq('id', params.id.slice(0, 255)).maybeSingle()
    if (postError) {throw postError}
    if (!post) {return NextResponse.json({ error: 'Draft not found' }, { status: 404 })}
    if (post.status === 'archived') {return NextResponse.json({ error: 'This draft is archived' }, { status: 409 })}
    if (post.status === 'published') {return NextResponse.json({ message: 'Already published', slug: post.slug, url: `/blog/${post.slug}`, already: true })}
    if (staticBlogSlugs().includes(post.slug)) {return NextResponse.json({ error: `/blog/${post.slug} already exists as a page in code` }, { status: 409 })}
    const problems = draftProblems({ ...post, body: Array.isArray(post.body) ? post.body : [] })
    if (problems.length) {return NextResponse.json({ error: 'Fix these first', problems: problems.slice(0, 50) }, { status: 400 })}
    // Away mode: nothing is published until it ends (checked again in SQL from schema 11).
    const away = await awayRefusal(supabase, 'publish')
    if (away) {return away}

    const { data, error } = schema >= SEO_SCHEMA.briefClaims
      ? await supabase.rpc('seo_publish_post', { p_post_id: post.id, p_user: caller.userId, p_version: reviewed })
      : await supabase.rpc('seo_publish_post', { p_post_id: post.id, p_user: caller.userId })
    if (error) {
      const answer = briefClaimError(error)
      if (answer) {return answer}
      if ((error.message ?? '').includes('seo_publish_limit')) {
        return NextResponse.json({ error: '3 posts went live in the last 7 days already. Publish this one later.', code: 'seo_publish_limit' }, { status: 409 })
      }
      if ((error.message ?? '').includes('seo_away')) {
        return NextResponse.json({ error: 'Away mode is on: blog posts are not published until it ends.', code: 'away_mode' }, { status: 409 })
      }
      throw error
    }
    const result = data as { already?: boolean; slug: string }
    if (result.already) {return NextResponse.json({ message: 'Already published', slug: result.slug, url: `/blog/${result.slug}`, already: true })}

    revalidatePath(`/blog/${post.slug}`)
    revalidatePath('/blog')
    revalidatePath('/sitemap.xml')
    await closeBlogDraftItems(supabase, post.id, 'approved', caller.userId, 'Published on SEO, Drafts')
    logAdminAction({ request, adminId: caller.userId, action: 'blog_post_published', targetType: 'blog_post', targetId: post.id, reason: 'Published from SEO, Drafts', after: { slug: post.slug, title: post.title } })
    return NextResponse.json({ message: 'Published', slug: post.slug, url: `/blog/${post.slug}` })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/seo/drafts/[id]/publish' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
