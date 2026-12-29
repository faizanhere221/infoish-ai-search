import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import {
  channelOfSlot, checkPostText, isMonday, POST_CHANNELS, REGULAR_SLOTS, PH_SLOTS, trackOfSlot, unknownFactRefs, type PostSlot,
} from '@/lib/posts/rules'
import {
  buildPostingContext, getPostsCaller, isPostingAgent, nameCheck, needsPostingMigration, postsAdminOnly, postsAgentOnly, postsUnauthorized,
} from '@/lib/posts/server'
import { citedFacts, draftInputSchema, POST_DRAFT_FIELDS, queuePostDraftItem, type PostDraftRow } from '@/lib/posts/drafts-server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const dateRe = /^\d{4}-\d{2}-\d{2}$/

// GET /api/admin/posts/drafts?from=YYYY-MM-DD&to=YYYY-MM-DD (admins)
// Post drafts whose week starts in [from, to] (default: this week and the
// next two), for the calendar.
export async function GET(request: NextRequest) {
  const caller = getPostsCaller(request)
  if (!caller) {return postsUnauthorized()}
  if (!caller.isAdmin) {return postsAdminOnly()}

  try {
    const sp = new URL(request.url).searchParams
    const today = new Date().toISOString().slice(0, 10)
    const from = sp.get('from') ?? new Date(Date.now() - 14 * 86_400_000).toISOString().slice(0, 10)
    const to = sp.get('to') ?? new Date(Date.now() + 21 * 86_400_000).toISOString().slice(0, 10)
    if (!dateRe.test(from) || !dateRe.test(to) || from > to) {
      return NextResponse.json({ error: 'from and to must be dates (YYYY-MM-DD), from first' }, { status: 400 })
    }
    const supabase = createServerSupabase()
    const missing = await needsPostingMigration(supabase)
    if (missing) {return missing}
    const { data, error } = await supabase.from('post_drafts').select(POST_DRAFT_FIELDS)
      .gte('week_of', from).lte('week_of', to).order('suggested_at', { ascending: true }).limit(200)
    if (error) {throw error}
    return NextResponse.json({ drafts: data ?? [], today })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/posts/drafts' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

const SLOTS = [...REGULAR_SLOTS, ...PH_SLOTS] as [PostSlot, ...PostSlot[]]

const createSchema = draftInputSchema.extend({
  week_of: z.string().refine(isMonday, 'Must be a Monday (YYYY-MM-DD)'),
  channel: z.enum(POST_CHANNELS),
  slot: z.enum(SLOTS),
})

// POST /api/admin/posts/drafts (posting agent only, scope posts:draft)
// Body: { week_of, channel, slot, text, fact_refs, checks?, run_id? }
// Saves one post draft and its Approvals item (type post_draft). Refused
// (400, with every problem) when the text breaks the writing rules, the
// pricing lines or the "approved to name" rule, or cites a fact the
// context did not give; 409 queue_full at 6 pending post drafts; 409
// posting_off when a super admin switched posting off. A retry with the same
// text answers the saved draft.
export async function POST(request: NextRequest) {
  const caller = getPostsCaller(request)
  if (!caller) {return postsUnauthorized()}
  if (!isPostingAgent(caller)) {return postsAgentOnly()}

  try {
    const parsed = createSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })
    }
    const b = parsed.data
    const supabase = createServerSupabase()
    const missing = await needsPostingMigration(supabase)
    if (missing) {return missing}

    if (channelOfSlot(b.slot) !== b.channel) {
      return NextResponse.json({ error: `${b.slot} belongs to ${channelOfSlot(b.slot)}` }, { status: 400 })
    }
    const ctx = await buildPostingContext(supabase, b.week_of)
    if (!ctx.enabled) {return NextResponse.json({ error: 'Posting is switched off on /admin/posts', code: 'posting_off' }, { status: 409 })}

    // A retry of a saved draft answers it; another text for the slot is refused.
    if (ctx.existing.includes(`${b.channel}:${b.slot}`)) {
      const { data: prior, error } = await supabase.from('post_drafts').select(POST_DRAFT_FIELDS)
        .eq('week_of', b.week_of).eq('channel', b.channel).eq('slot', b.slot).maybeSingle()
      if (error) {throw error}
      if (prior && (prior as unknown as PostDraftRow).text === b.text) {
        return NextResponse.json({ message: 'Already saved', draft: prior, replay: true })
      }
      return NextResponse.json({ error: 'This slot has a draft already this week', code: 'already_drafted' }, { status: 409 })
    }
    if (!ctx.plan.some((p) => p.channel === b.channel && p.slot === b.slot)) {
      return NextResponse.json({ error: `${b.slot} is not in the plan for the week of ${b.week_of}`, code: 'not_planned' }, { status: 400 })
    }
    if (ctx.room <= 0) {
      return NextResponse.json({ error: `${ctx.pending} post drafts are waiting (cap ${ctx.cap}): the run skips until some are decided`, code: 'queue_full' }, { status: 409 })
    }

    const track = trackOfSlot(b.slot)
    const problems = [...checkPostText(b.text, b.channel, track).problems]
    const unknown = unknownFactRefs(b.fact_refs, ctx.facts)
    if (unknown.length) {problems.push(`cites facts the context did not give: ${unknown.join(', ')}`)}
    problems.push(...(await nameCheck(supabase, b.text)))
    if (problems.length) {
      return NextResponse.json({ error: 'The draft breaks the posting rules', code: 'post_rules', problems }, { status: 400 })
    }

    const plan = ctx.plan.find((p) => p.channel === b.channel && p.slot === b.slot)
    let runId: string | null = null
    if (b.run_id) {
      const { data: run } = await supabase.from('agent_runs').select('id').eq('id', b.run_id).maybeSingle()
      runId = run?.id ?? null
    }
    const { data: row, error: insErr } = await supabase.from('post_drafts').insert({
      week_of: b.week_of, channel: b.channel, track, slot: b.slot, suggested_at: plan?.suggested_at,
      text: b.text, fact_refs: citedFacts(b.fact_refs, ctx.facts), checks: b.checks ?? {},
      run_id: runId, key_id: caller.agentKeyId,
    }).select(POST_DRAFT_FIELDS).single()
    if (insErr) {
      if (insErr.code === '23505') {return NextResponse.json({ error: 'This slot has a draft already this week', code: 'already_drafted' }, { status: 409 })}
      throw insErr
    }
    const draft = row as unknown as PostDraftRow
    try {
      draft.approval_id = await queuePostDraftItem(supabase, draft, { keyId: caller.agentKeyId, runId })
    } catch (err) {
      // No draft without its Approvals item: the next run drafts the slot again.
      await supabase.from('post_drafts').delete().eq('id', draft.id)
      throw err
    }

    // A shipped feature is used once.
    const shippedIds = b.fact_refs.filter((r) => r.startsWith('shipped:')).map((r) => r.slice(8))
    if (shippedIds.length) {
      await supabase.from('post_shipped_items').update({ first_used_week: b.week_of, updated_at: new Date().toISOString() })
        .in('id', shippedIds).is('first_used_week', null)
    }
    return NextResponse.json({ message: 'Draft saved to Approvals', draft }, { status: 201 })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/posts/drafts' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
