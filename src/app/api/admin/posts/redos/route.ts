import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { buildPostingContext, getPostsCaller, isPostingAgent, needsPostingMigration, postsAgentOnly, postsUnauthorized } from '@/lib/posts/server'
import { POST_DRAFT_FIELDS, type PostDraftRow } from '@/lib/posts/drafts-server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

// GET /api/admin/posts/redos (posting agent only, scope posts:draft)
// Drafts sent back from Approvals (status redo), oldest first, each with
// the note, its current text and the facts of its week. The daily redo run
// reads this; an empty list means no model call.
export async function GET(request: NextRequest) {
  const caller = getPostsCaller(request)
  if (!caller) {return postsUnauthorized()}
  if (!isPostingAgent(caller)) {return postsAgentOnly()}

  try {
    const supabase = createServerSupabase()
    const missing = await needsPostingMigration(supabase)
    if (missing) {return missing}
    const { data, error } = await supabase.from('post_drafts').select(POST_DRAFT_FIELDS)
      .eq('status', 'redo').order('decided_at', { ascending: true }).limit(20)
    if (error) {throw error}
    const rows = (data ?? []) as unknown as PostDraftRow[]
    const weeks = [...new Set(rows.map((r) => r.week_of))]
    const contexts = new Map(await Promise.all(weeks.map(async (w) => [w, await buildPostingContext(supabase, w)] as const)))
    const enabled = rows.length ? [...contexts.values()][0].enabled : true
    return NextResponse.json({
      enabled,
      redos: rows.map((r) => ({ draft: r, redo_note: r.redo_note, facts: contexts.get(r.week_of)?.facts ?? [] })),
    })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/posts/redos' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
