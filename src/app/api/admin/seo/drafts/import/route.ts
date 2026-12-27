import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { logAdminAction } from '@/lib/admin-action'
import { blockSchema, BLOG_CATEGORIES } from '@/lib/seo/blocks'
import { textToBlocks } from '@/lib/seo/blog-migration'
import { staticBlogSlugs } from '@/lib/seo/static-pages'
import { getSeoCaller, SEO_SCHEMA, seoForbidden, seoSchemaVersion, seoUnauthorized } from '@/lib/seo/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const importSchema = z.object({
  slug: z.string().trim().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/).max(100),
  title: z.string().trim().min(3).max(300),
  description: z.string().trim().max(400).default(''),
  category: z.enum(BLOG_CATEGORIES).default('Guide'),
  // Plain text or simple Markdown (textToBlocks()), at most 200 KB.
  text: z.string().min(1).max(200_000),
  origin_note: z.string().trim().max(300).optional(),
  origin_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
})

// POST /api/admin/seo/drafts/import (admins, schema 13): an old draft from
// the retired daily blog task (a Google Doc, a file) goes straight to
// quarantine (status quarantined, origin import). Nothing is published or
// reviewed here: a super admin salvages it later (at most 3 in 7 days).
export async function POST(request: NextRequest) {
  const caller = getSeoCaller(request)
  if (!caller) {return seoUnauthorized()}
  if (!caller.isAdmin || caller.isAgent) {return seoForbidden()}
  try {
    const parsed = importSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {return NextResponse.json({ error: 'Invalid request', details: parsed.error.flatten().fieldErrors }, { status: 400 })}
    const d = parsed.data
    const supabase = createServerSupabase()
    if ((await seoSchemaVersion(supabase)) < SEO_SCHEMA.blogMigration) {
      return NextResponse.json({ error: 'Run supabase/seo_blog_migration_migration.sql in the Supabase SQL Editor first.', code: 'seo_migration_needed' }, { status: 409 })
    }
    if (staticBlogSlugs().includes(d.slug)) {return NextResponse.json({ error: `/blog/${d.slug} already exists as a page in code. Pick another slug.` }, { status: 409 })}
    const { data: existing, error: exErr } = await supabase.from('blog_posts').select('id, status').eq('slug', d.slug).maybeSingle()
    if (exErr) {throw exErr}
    if (existing) {return NextResponse.json({ error: `A post with the slug ${d.slug} exists already (${existing.status}).`, code: 'seo_slug_taken' }, { status: 409 })}

    const blocks = textToBlocks(d.text)
    const body = z.array(blockSchema).safeParse(blocks)
    if (!body.success || !body.data.length) {return NextResponse.json({ error: 'No readable text in this draft.' }, { status: 400 })}

    const now = new Date().toISOString()
    const { data, error } = await supabase.from('blog_posts').insert({
      slug: d.slug, title: d.title, description: d.description, category: d.category, body: body.data,
      status: 'quarantined', origin: 'import', origin_note: d.origin_note ?? null, origin_date: d.origin_date ?? null,
      quarantined_at: now, brief_id: null,
    }).select('id, slug').single()
    if (error) {
      if (error.code === '23505') {return NextResponse.json({ error: `A post with the slug ${d.slug} exists already.`, code: 'seo_slug_taken' }, { status: 409 })}
      throw error
    }
    logAdminAction({ request, adminId: caller.userId, action: 'seo_old_draft_imported', targetType: 'blog_post', targetId: data.id, reason: 'Old draft into quarantine', after: { slug: data.slug, blocks: body.data.length } })
    return NextResponse.json({ message: 'Imported into quarantine', draft: { id: data.id, slug: data.slug, blocks: body.data.length } })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/seo/drafts/import' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
