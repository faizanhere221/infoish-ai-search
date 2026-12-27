import { NextRequest, NextResponse } from 'next/server'
import { revalidatePath } from 'next/cache'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { logAdminAction } from '@/lib/admin-action'
import { BLOG_CATEGORIES, blockSchema, draftProblems } from '@/lib/seo/blocks'
import { getSeoCaller, NEEDS_SEO_MIGRATION, SEO_SCHEMA, seoForbidden, seoSchemaVersion, seoUnauthorized } from '@/lib/seo/server'
import { closeBlogDraftItems } from '@/lib/seo/blog-migration-server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const editSchema = z.object({
  title: z.string().trim().min(10).max(120).optional(),
  meta_title: z.string().trim().min(10).max(70).nullable().optional(),
  description: z.string().trim().min(50).max(160).optional(),
  excerpt: z.string().trim().max(600).nullable().optional(),
  category: z.enum(BLOG_CATEGORIES).optional(),
  body: z.array(blockSchema).min(3).max(200).optional(),
})

const bodySchema = z.union([
  z.object({ action: z.literal('edit'), changes: editSchema }),
  // Back to the writing task with a note: the brief shows up for it again.
  z.object({ action: z.literal('send_back'), note: z.string().trim().min(3).max(2000) }),
  z.object({ action: z.literal('archive'), note: z.string().trim().max(2000).optional() }),
])

const COLUMNS = 'id, slug, title, meta_title, description, excerpt, category, body, status, brief_id, author, review_note, created_at, updated_at, published_at, published_by'

// GET /api/admin/seo/drafts/[id] (admins): one post with its brief.
export async function GET(request: NextRequest, { params }: { params: { id: string } }) {
  const caller = getSeoCaller(request)
  if (!caller) {return seoUnauthorized()}
  if (!caller.isAdmin) {return seoForbidden()}

  try {
    const supabase = createServerSupabase()
    const version = await seoSchemaVersion(supabase)
    if (version < 1) {return NextResponse.json(NEEDS_SEO_MIGRATION, { status: 409 })}
    // From schema 12: the version publish compares, and whether it was sent back.
    const cols: string = version >= SEO_SCHEMA.briefClaims ? `${COLUMNS}, version, sent_back_at` : COLUMNS
    const { data: post, error } = await supabase.from('blog_posts').select(cols).eq('id', params.id.slice(0, 255))
      .maybeSingle<{ id: string; brief_id: string | null; body: unknown } & Record<string, unknown>>()
    if (error) {throw error}
    if (!post) {return NextResponse.json({ error: 'Draft not found' }, { status: 404 })}
    let brief = null
    if (post.brief_id) {
      const r = await supabase.from('seo_briefs').select('id, slug, title, keyword, audience, country, angle, outline, sources, facts, internal_links, status').eq('id', post.brief_id).maybeSingle()
      if (r.error) {throw r.error}
      brief = r.data
    }
    return NextResponse.json({ draft: post, brief, problems: draftProblems({ ...(post as unknown as Parameters<typeof draftProblems>[0]), body: Array.isArray(post.body) ? post.body : [] }) })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/seo/drafts/[id]' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// PATCH /api/admin/seo/drafts/[id] (admins)
//   edit: change the text. A published post changes for visitors at once,
//         so editing one is super admin only (like publishing).
//   send_back: the writing task redrafts it (note required).
//   archive: drop a draft (never a published post here).
export async function PATCH(request: NextRequest, { params }: { params: { id: string } }) {
  const caller = getSeoCaller(request)
  if (!caller) {return seoUnauthorized()}
  if (!caller.isAdmin) {return seoForbidden()}

  try {
    const parsed = bodySchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })
    }
    const input = parsed.data
    const supabase = createServerSupabase()
    if ((await seoSchemaVersion(supabase)) < 1) {return NextResponse.json(NEEDS_SEO_MIGRATION, { status: 409 })}
    const { data: post, error } = await supabase.from('blog_posts').select(COLUMNS).eq('id', params.id.slice(0, 255)).maybeSingle()
    if (error) {throw error}
    if (!post) {return NextResponse.json({ error: 'Draft not found' }, { status: 404 })}
    const now = new Date().toISOString()

    if (input.action === 'edit') {
      if (post.status === 'published' && !caller.isSuperAdmin) {
        return NextResponse.json({ error: 'Only a super admin edits a published post' }, { status: 403 })
      }
      const merged = { ...post, ...input.changes }
      const problems = draftProblems({ ...merged, body: input.changes.body ?? (Array.isArray(post.body) ? post.body : []) })
      if (problems.length) {return NextResponse.json({ error: 'The text breaks the content rules', problems: problems.slice(0, 50) }, { status: 400 })}
      const { error: upError } = await supabase.from('blog_posts').update({ ...input.changes, updated_at: now }).eq('id', post.id)
      if (upError) {throw upError}
      if (post.status === 'published') {
        revalidatePath(`/blog/${post.slug}`)
        revalidatePath('/blog')
        logAdminAction({ request, adminId: caller.userId, action: 'blog_post_edited', targetType: 'blog_post', targetId: post.id, reason: 'Edited a live post on SEO, Drafts', after: { fields: Object.keys(input.changes) } })
      }
      return NextResponse.json({ message: 'Saved' })
    }

    if (post.status === 'published') {return NextResponse.json({ error: 'This post is live. Edit it instead.' }, { status: 409 })}

    if (input.action === 'send_back') {
      // An old draft (quarantined or salvaged) has no brief and no writer:
      // marking it sent back would block its publish for good.
      if (!post.brief_id) {
        return NextResponse.json({ error: 'No writer drafts this one. Edit it here, or archive it.', code: 'seo_no_writer' }, { status: 409 })
      }
      // From schema 12: the draft is marked sent back (only then the writer
      // replaces it) and the brief is open for a new claim (approved).
      const claims = (await seoSchemaVersion(supabase)) >= SEO_SCHEMA.briefClaims
      const { error: upError } = await supabase.from('blog_posts').update({ review_note: input.note, updated_at: now, ...(claims ? { sent_back_at: now } : {}) }).eq('id', post.id)
      if (upError) {throw upError}
      if (post.brief_id) {
        const { error: bError } = await supabase.from('seo_briefs').update(claims ? { status: 'approved', claim_token: null, claim_expires_at: null, claimed_by: null } : { status: 'drafting' })
          .eq('id', post.brief_id).neq('status', 'published')
        if (bError) {throw bError}
      }
      await closeBlogDraftItems(supabase, post.id, 'redo', caller.userId, input.note)
      return NextResponse.json({ message: 'Sent back to the writing task' })
    }

    const { error: upError } = await supabase.from('blog_posts').update({ status: 'archived', review_note: input.note ?? post.review_note, updated_at: now }).eq('id', post.id)
    if (upError) {throw upError}
    if (post.brief_id) {
      const { error: bError } = await supabase.from('seo_briefs').update({ status: 'rejected' }).eq('id', post.brief_id).neq('status', 'published')
      if (bError) {throw bError}
    }
    await closeBlogDraftItems(supabase, post.id, 'rejected', caller.userId, input.note ?? 'Archived on SEO, Drafts')
    return NextResponse.json({ message: 'Archived' })
  } catch (err) {
    captureError(err, { route: 'PATCH /api/admin/seo/drafts/[id]' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
