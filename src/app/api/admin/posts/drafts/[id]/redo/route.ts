import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { checkPostText, unknownFactRefs } from '@/lib/posts/rules'
import {
  buildPostingContext, getPostsCaller, isPostingAgent, nameCheck, needsPostingMigration, postsAgentOnly, postsUnauthorized,
} from '@/lib/posts/server'
import { citedFacts, draftInputSchema, POST_DRAFT_FIELDS, queuePostDraftItem, type PostDraftRow } from '@/lib/posts/drafts-server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

// POST /api/admin/posts/drafts/[id]/redo (posting agent only, scope posts:draft)
// Body: { text, fact_refs, checks?, run_id? }
// The new version of a draft sent back from Approvals (status redo): the
// same checks as a new draft, then version + 1 and a new Approvals item.
// Only a draft waiting for its redo takes one (409 otherwise).
export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  const caller = getPostsCaller(request)
  if (!caller) {return postsUnauthorized()}
  if (!isPostingAgent(caller)) {return postsAgentOnly()}

  try {
    const parsed = draftInputSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })
    }
    const b = parsed.data
    const supabase = createServerSupabase()
    const missing = await needsPostingMigration(supabase)
    if (missing) {return missing}

    const { data: cur, error } = await supabase.from('post_drafts').select(POST_DRAFT_FIELDS).eq('id', params.id.slice(0, 255)).maybeSingle()
    if (error) {throw error}
    if (!cur) {return NextResponse.json({ error: 'Post draft not found' }, { status: 404 })}
    const d = cur as unknown as PostDraftRow
    if (d.status !== 'redo') {return NextResponse.json({ error: `Not waiting for a redo (${d.status})`, code: 'not_redo' }, { status: 409 })}

    const ctx = await buildPostingContext(supabase, d.week_of)
    if (!ctx.enabled) {return NextResponse.json({ error: 'Posting is switched off on /admin/posts', code: 'posting_off' }, { status: 409 })}
    const problems = [...checkPostText(b.text, d.channel, d.track).problems]
    // A redo may also cite the facts the first version used.
    const facts = [...ctx.facts, ...d.fact_refs.map((f) => ({ id: f.id, kind: 'earlier', text: f.text, source: 'first version' }))]
    const unknown = unknownFactRefs(b.fact_refs, facts)
    if (unknown.length) {problems.push(`cites facts the context did not give: ${unknown.join(', ')}`)}
    problems.push(...(await nameCheck(supabase, b.text)))
    if (problems.length) {
      return NextResponse.json({ error: 'The draft breaks the posting rules', code: 'post_rules', problems }, { status: 400 })
    }

    const now = new Date().toISOString()
    const { data: updated, error: upErr } = await supabase.from('post_drafts').update({
      text: b.text, original_text: null, fact_refs: citedFacts(b.fact_refs, facts), version: d.version + 1, status: 'pending',
      checks: { ...(b.checks ?? {}), redo_of_version: d.version, redo_note: d.redo_note },
      decided_by: null, decided_at: null, key_id: caller.agentKeyId, updated_at: now,
    }).eq('id', d.id).eq('status', 'redo').eq('version', d.version).select(POST_DRAFT_FIELDS).maybeSingle()
    if (upErr) {throw upErr}
    if (!updated) {return NextResponse.json({ error: 'Changed a moment ago. Read it again.', code: 'conflict' }, { status: 409 })}
    const draft = updated as unknown as PostDraftRow
    try {
      draft.approval_id = await queuePostDraftItem(supabase, draft, { keyId: caller.agentKeyId, runId: b.run_id ?? null })
    } catch (err) {
      // Back to waiting for its redo: the next run tries again.
      await supabase.from('post_drafts').update({ status: 'redo', text: d.text, version: d.version, fact_refs: d.fact_refs, checks: d.checks, updated_at: now }).eq('id', d.id)
      throw err
    }
    return NextResponse.json({ message: 'New version saved to Approvals', draft }, { status: 201 })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/posts/drafts/[id]/redo' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
