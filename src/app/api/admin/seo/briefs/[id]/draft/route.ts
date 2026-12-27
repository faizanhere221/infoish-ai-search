import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { draftProblems, draftSchema } from '@/lib/seo/blocks'
import { QUEUE_CAPS } from '@/lib/queue/rules'
import { getSeoCaller, isWriter, NEEDS_SEO_MIGRATION, SEO_SCHEMA, seoSchemaVersion, seoUnauthorized, WRITABLE_BRIEF_STATUSES } from '@/lib/seo/server'
import { briefClaimError } from '@/lib/seo/brief-claims'
import { queueBlogDraftItem } from '@/lib/seo/blog-migration-server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

// POST /api/admin/seo/briefs/[id]/draft (writer only, scope briefs:draft)
// Saves the post for an approved brief as pending_review and marks the
// brief drafted. That is all this key can do: it never publishes (only
// Faizan does, on SEO, Drafts) and never touches a published post.
// Refused with the list of problems when the text breaks the content rules
// (banned words, dashes, links that are not our paths or https).
// From schema 12 (seo_brief_claims_migration.sql) the body carries
// claim_token from POST /briefs/[id]/claim and the save is seo_save_draft():
// one post per brief, a retry with the same token returns the saved draft,
// and a draft waiting for review is never overwritten (only one Faizan sent
// back is replaced). Before it, the old path below.
export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  const caller = getSeoCaller(request)
  if (!caller) {return seoUnauthorized()}
  if (!isWriter(caller)) {return NextResponse.json({ error: 'Only the writer key saves drafts' }, { status: 403 })}

  try {
    const raw = await request.json().catch(() => null)
    const parsed = draftSchema.safeParse(raw)
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })
    }
    const d = parsed.data
    const problems = draftProblems(d)
    if (problems.length) {
      return NextResponse.json({ error: 'The draft breaks the content rules', problems: problems.slice(0, 50) }, { status: 400 })
    }

    const supabase = createServerSupabase()
    const version = await seoSchemaVersion(supabase)
    if (version < 1) {return NextResponse.json(NEEDS_SEO_MIGRATION, { status: 409 })}
    if (version >= SEO_SCHEMA.briefClaims) {
      const token = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).claim_token : null
      if (typeof token !== 'string' || token.length < 16 || token.length > 64) {
        return NextResponse.json({ error: 'claim_token required: claim the brief first (POST /api/admin/seo/briefs/{id}/claim)', code: 'seo_claim_invalid' }, { status: 400 })
      }
      const briefId = params.id.slice(0, 255)
      // Queue cap: a new draft (not the redraft of one sent back) waits for room.
      const { data: mine, error: mineErr } = await supabase.from('blog_posts').select('id, sent_back_at').eq('brief_id', briefId).maybeSingle()
      if (mineErr) {throw mineErr}
      if (!mine || !mine.sent_back_at) {
        const { count, error: cErr } = await supabase.from('blog_posts').select('id', { count: 'exact', head: true }).eq('status', 'pending_review').is('sent_back_at', null)
        if (cErr) {throw cErr}
        if (!mine && (count ?? 0) >= QUEUE_CAPS.blog_drafts) {
          return NextResponse.json({ error: `${QUEUE_CAPS.blog_drafts} drafts are waiting to publish already: the writer pauses until one is published or archived`, code: 'queue_full' }, { status: 409 })
        }
      }
      const row = { title: d.title, meta_title: d.meta_title ?? null, description: d.description, excerpt: d.excerpt ?? null, category: d.category, body: d.body }
      const { data, error } = await supabase.rpc('seo_save_draft', { p_brief_id: briefId, p_key_id: caller.agentKeyId, p_claim_token: token, p_row: row })
      if (error) {
        const answer = briefClaimError(error)
        if (answer) {return answer}
        throw error
      }
      const r = data as { replay?: boolean; created?: boolean; post_id: string; slug: string; version: number; status: string }
      // An Approvals item for this version (schema 13); a replay queued it already.
      if (!r.replay) {
        await queueBlogDraftItem(supabase, { id: r.post_id, slug: r.slug, title: d.title, description: d.description, meta_title: d.meta_title ?? null, version: r.version, brief_id: briefId }, { keyId: caller.agentKeyId })
      }
      return NextResponse.json({
        message: r.replay ? 'Already saved: this claim produced this draft' : 'Draft saved for review',
        post: { id: r.post_id, slug: r.slug, status: r.status, version: r.version }, replay: !!r.replay,
      }, { status: r.created ? 201 : 200 })
    }
    const { data: brief, error: briefError } = await supabase.from('seo_briefs').select('id, slug, status').eq('id', params.id.slice(0, 255)).maybeSingle()
    if (briefError) {throw briefError}
    if (!brief || !(WRITABLE_BRIEF_STATUSES as readonly string[]).includes(brief.status)) {
      return NextResponse.json({ error: 'Brief not found' }, { status: 404 })
    }

    const { data: existing, error: existingError } = await supabase.from('blog_posts').select('id, status, brief_id').eq('slug', brief.slug).maybeSingle()
    if (existingError) {throw existingError}
    if (existing && (existing.status === 'published' || (existing.brief_id && existing.brief_id !== brief.id))) {
      return NextResponse.json({ error: `/blog/${brief.slug} is already taken` }, { status: 409 })
    }
    // Queue cap (v4.1 section 3): 2 drafts waiting to publish at most; the
    // writer pauses. A new version of a draft already waiting is fine.
    if (!existing || existing.status !== 'pending_review') {
      const { count, error: cErr } = await supabase.from('blog_posts').select('id', { count: 'exact', head: true }).eq('status', 'pending_review')
      if (cErr) {throw cErr}
      if ((count ?? 0) >= QUEUE_CAPS.blog_drafts) {
        return NextResponse.json({ error: `${QUEUE_CAPS.blog_drafts} drafts are waiting to publish already: the writer pauses until one is published or archived`, code: 'queue_full' }, { status: 409 })
      }
    }

    const row = {
      title: d.title, meta_title: d.meta_title ?? null, description: d.description, excerpt: d.excerpt ?? null,
      category: d.category, body: d.body, status: 'pending_review', review_note: null,
      created_by_key: caller.agentKeyId, updated_at: new Date().toISOString(),
    }
    let postId: string
    if (existing) {
      // Conditional: a post published in the meantime is never overwritten.
      const { data, error } = await supabase.from('blog_posts').update(row).eq('id', existing.id).neq('status', 'published').select('id')
      if (error) {throw error}
      if (!data || data.length === 0) {return NextResponse.json({ error: `/blog/${brief.slug} is already published` }, { status: 409 })}
      postId = existing.id
    } else {
      const { data, error } = await supabase.from('blog_posts').insert({ ...row, slug: brief.slug, brief_id: brief.id }).select('id').single()
      if (error) {
        if (error.code === '23505') {return NextResponse.json({ error: 'Saved by another request at the same time. Send it again.' }, { status: 409 })}
        throw error
      }
      postId = data.id
    }

    const { error: markError } = await supabase.from('seo_briefs').update({ status: 'drafted', drafted_at: new Date().toISOString() })
      .eq('id', brief.id).in('status', [...WRITABLE_BRIEF_STATUSES])
    if (markError) {throw markError}
    return NextResponse.json({ message: 'Draft saved for review', post: { id: postId, slug: brief.slug, status: 'pending_review' } }, { status: existing ? 200 : 201 })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/seo/briefs/[id]/draft' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
