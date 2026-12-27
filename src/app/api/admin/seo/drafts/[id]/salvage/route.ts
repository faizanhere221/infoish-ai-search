import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { logAdminAction } from '@/lib/admin-action'
import { requireSuperAdmin } from '@/lib/admin-auth'
import { salvageProblem, SALVAGE_PER_WEEK } from '@/lib/seo/blog-migration'
import { loadCutover, queueBlogDraftItem } from '@/lib/seo/blog-migration-server'
import { loadInventoryRow } from '@/lib/seo/inventory-server'
import { staticBlogSlugs } from '@/lib/seo/static-pages'
import { getSeoCaller, SEO_SCHEMA, seoSchemaVersion, seoUnauthorized } from '@/lib/seo/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

// POST /api/admin/seo/drafts/[id]/salvage (super admin, schema 13): a
// quarantined old draft back to pending_review, so it is reviewed like a
// writer draft (an Approvals item, then publish on SEO, Drafts). Needs the
// cutover date passed and the inventory row classified salvage with no
// competing page (salvageProblem()); seo_salvage_draft() allows 3 in 7
// days. Its publish counts in the 3 posts a week like any other.
export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  const denied = requireSuperAdmin(request)
  if (denied) {return denied}
  const caller = getSeoCaller(request)
  if (!caller || caller.isAgent) {return seoUnauthorized()}
  try {
    const supabase = createServerSupabase()
    if ((await seoSchemaVersion(supabase)) < SEO_SCHEMA.blogMigration) {
      return NextResponse.json({ error: 'Run supabase/seo_blog_migration_migration.sql in the Supabase SQL Editor first.', code: 'seo_migration_needed' }, { status: 409 })
    }
    const { data: post, error: postErr } = await supabase.from('blog_posts')
      .select('id, slug, title, description, meta_title, status, brief_id, origin, version').eq('id', params.id.slice(0, 255)).maybeSingle()
    if (postErr) {throw postErr}
    if (!post) {return NextResponse.json({ error: 'Draft not found' }, { status: 404 })}
    const since = new Date(Date.now() - 7 * 86_400_000).toISOString()
    const [cutover, inventory, week] = await Promise.all([
      loadCutover(supabase),
      loadInventoryRow(supabase, `/blog/${post.slug}`),
      supabase.from('blog_posts').select('id', { count: 'exact', head: true }).gte('salvaged_at', since),
    ])
    if (week.error) {throw week.error}
    const problem = salvageProblem({
      status: post.status, cutover, salvagedLast7d: week.count ?? 0, staticSlug: staticBlogSlugs().includes(post.slug),
      inventory: inventory ? { status: inventory.status, competing_path: inventory.competing_path, missing: inventory.missing } : null,
    })
    if (problem) {return NextResponse.json({ error: problem, code: 'seo_salvage_refused' }, { status: 409 })}

    const { data, error } = await supabase.rpc('seo_salvage_draft', { p_post_id: post.id, p_user: caller.userId })
    if (error) {
      const msg = error.message ?? ''
      if (msg.includes('seo_salvage_limit')) {return NextResponse.json({ error: `${SALVAGE_PER_WEEK} drafts were salvaged in the last 7 days. Salvage this one later.`, code: 'seo_salvage_limit' }, { status: 409 })}
      if (msg.includes('seo_not_quarantined')) {return NextResponse.json({ error: 'Only a quarantined draft is salvaged.', code: 'seo_not_quarantined' }, { status: 409 })}
      throw error
    }
    await queueBlogDraftItem(supabase, post, { salvaged: true })
    logAdminAction({ request, adminId: caller.userId, action: 'seo_old_draft_salvaged', targetType: 'blog_post', targetId: post.id, reason: 'Salvaged from quarantine', after: { slug: post.slug, origin: post.origin } })
    return NextResponse.json({ message: 'Salvaged: the draft waits for review on SEO, Drafts', result: data })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/seo/drafts/[id]/salvage' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
