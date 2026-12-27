import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { logAdminAction } from '@/lib/admin-action'
import { requireSuperAdmin } from '@/lib/admin-auth'
import { BLOG_CUTOVER_KEY, SALVAGE_PER_WEEK } from '@/lib/seo/blog-migration'
import { loadBlogMigration, loadCutover } from '@/lib/seo/blog-migration-server'
import { getSeoCaller, SEO_SCHEMA, seoForbidden, seoSchemaVersion, seoUnauthorized } from '@/lib/seo/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const NEEDS_BLOG_MIGRATION = {
  error: 'Run supabase/seo_blog_migration_migration.sql in the Supabase SQL Editor first.',
  code: 'seo_migration_needed',
}

// GET /api/admin/seo/blog-migration (admins): the cutover date, old blog
// rows classified or not, quarantined drafts, salvages in the last 7 days.
export async function GET(request: NextRequest) {
  const caller = getSeoCaller(request)
  if (!caller) {return seoUnauthorized()}
  if (!caller.isAdmin) {return seoForbidden()}
  try {
    const supabase = createServerSupabase()
    if ((await seoSchemaVersion(supabase)) < SEO_SCHEMA.blogMigration) {return NextResponse.json(NEEDS_BLOG_MIGRATION, { status: 409 })}
    return NextResponse.json({ migration: { ...(await loadBlogMigration(supabase)), salvage_limit: SALVAGE_PER_WEEK } })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/seo/blog-migration' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

const postSchema = z.object({
  action: z.literal('set_cutover'),
  // The day the old daily blog task stopped (or stops). null clears it.
  cutover_at: z.string().datetime({ offset: true }).nullable(),
})

// POST /api/admin/seo/blog-migration (super admin): {action: 'set_cutover',
// cutover_at}. Logged. Salvage and the go-live check wait for it to pass.
export async function POST(request: NextRequest) {
  const denied = requireSuperAdmin(request)
  if (denied) {return denied}
  const caller = getSeoCaller(request)
  if (!caller || caller.isAgent) {return seoUnauthorized()}
  try {
    const parsed = postSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {return NextResponse.json({ error: 'Invalid request', details: parsed.error.flatten().fieldErrors }, { status: 400 })}
    const supabase = createServerSupabase()
    if ((await seoSchemaVersion(supabase)) < SEO_SCHEMA.blogMigration) {return NextResponse.json(NEEDS_BLOG_MIGRATION, { status: 409 })}
    const before = await loadCutover(supabase)
    const value = parsed.data.cutover_at ? new Date(parsed.data.cutover_at).toISOString() : null
    const { error } = await supabase.from('outreach_settings').upsert({ key: BLOG_CUTOVER_KEY, value, updated_at: new Date().toISOString(), updated_by: caller.userId }, { onConflict: 'key' })
    if (error) {throw error}
    logAdminAction({ request, adminId: caller.userId, action: 'seo_blog_cutover_set', targetType: 'settings', targetId: BLOG_CUTOVER_KEY, reason: 'Blog cutover date', before: { cutover_at: before }, after: { cutover_at: value } })
    return NextResponse.json({ message: 'Saved', migration: { ...(await loadBlogMigration(supabase)), salvage_limit: SALVAGE_PER_WEEK } })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/seo/blog-migration' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
