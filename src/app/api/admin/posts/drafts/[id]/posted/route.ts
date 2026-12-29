import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { logAdminAction } from '@/lib/admin-action'
import { isLinkedInPostUrl } from '@/lib/posts/rules'
import { getPostsCaller, needsPostingMigration, postsAdminOnly, postsUnauthorized } from '@/lib/posts/server'
import { POST_DRAFT_FIELDS, type PostDraftRow } from '@/lib/posts/drafts-server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const schema = z.object({ url: z.string().trim().min(1).max(500) })

// POST /api/admin/posts/drafts/[id]/posted (admins)
// Body: { url }: the live LinkedIn post (https, linkedin.com).
// An approved draft becomes posted. One conditional UPDATE: a second click
// with the same URL is a no-op, a different URL is a 409.
export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  const caller = getPostsCaller(request)
  if (!caller) {return postsUnauthorized()}
  if (!caller.isAdmin) {return postsAdminOnly()}

  try {
    const parsed = schema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })
    }
    const url = parsed.data.url
    if (!isLinkedInPostUrl(url)) {
      return NextResponse.json({ error: 'Paste the LinkedIn post link (https://www.linkedin.com/posts/... or /feed/update/...)', fields: { url: ['Not a LinkedIn post URL'] } }, { status: 400 })
    }
    const supabase = createServerSupabase()
    const missing = await needsPostingMigration(supabase)
    if (missing) {return missing}

    const id = params.id.slice(0, 255)
    const now = new Date().toISOString()
    const { data, error } = await supabase.from('post_drafts')
      .update({ status: 'posted', posted_url: url, posted_at: now, posted_by: caller.userId, updated_at: now })
      .eq('id', id).eq('status', 'approved').select(POST_DRAFT_FIELDS).maybeSingle()
    if (error) {throw error}
    if (!data) {
      const { data: cur, error: curErr } = await supabase.from('post_drafts').select(POST_DRAFT_FIELDS).eq('id', id).maybeSingle()
      if (curErr) {throw curErr}
      if (!cur) {return NextResponse.json({ error: 'Post draft not found' }, { status: 404 })}
      const d = cur as unknown as PostDraftRow
      if (d.status === 'posted' && d.posted_url === url) {return NextResponse.json({ message: 'Already marked posted', draft: d })}
      return NextResponse.json({ error: d.status === 'posted' ? 'Already marked posted with another link' : `Approve it first (it is ${d.status})`, draft: d }, { status: 409 })
    }
    logAdminAction({
      request, adminId: caller.userId, action: 'post_marked_posted', targetType: 'post_draft', targetId: id,
      reason: 'posted on LinkedIn', before: { status: 'approved' }, after: { status: 'posted', url },
    })
    return NextResponse.json({ message: 'Marked posted', draft: data })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/posts/drafts/[id]/posted' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
