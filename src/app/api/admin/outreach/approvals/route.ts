import { NextRequest, NextResponse } from 'next/server'
import { approvalCreatorIds, blockedApprovalMessage } from '@/lib/outreach/blocks'
import { blockedLeadIds } from '@/lib/outreach/blocks-server'
import { createServerSupabase } from '@/lib/db'
import { ApplyError, applyApproval } from '@/lib/outreach/approvals-apply'
import { captureError } from '@/lib/error-tracking'
import {
  APPROVAL_PRIORITIES, APPROVAL_STATUSES, APPROVAL_TYPES, approvalCreateSchema, checkApprovalPayload, isSeoOnlyItem, type ApprovalRow,
} from '@/lib/outreach/approvals'
import { PARTNER_LISTS } from '@/lib/outreach/partners-server'
import { NEEDS_AGENTS_MIGRATION, NEEDS_VETTING_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { checkShortlistVetting, vettingSummaries } from '@/lib/outreach/vetting-server'
import { monthToDateCost } from '@/lib/outreach/agent-runs'
import { generationAllowed } from '@/lib/queue/rules'
import { queueCounts, queueReady, queueSummary } from '@/lib/queue/server'
import { adminOnly, getOutreachCaller, leadTypeFromId, loadTeam, teamNameMap, unauthorized } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

const MAX_LIMIT = 100

function pick<T extends string>(v: string | null, list: readonly T[]): T | null {
  return v && (list as readonly string[]).includes(v) ? (v as T) : null
}

// GET /api/admin/outreach/approvals
//   admins: ?status=pending (default) | approved | edited | rejected | redo | all,
//           &type=, &agent=, &priority=, &limit=, &offset=.
//           Pending sorts opt-outs, then urgent, then oldest first. Also
//           returns pending counts per priority and the agents' month-to-date cost.
//   agents (approvals:read): only their own items, for feedback: decided
//           items (?status=edited|rejected|redo) since ?since=<ISO time>.
export async function GET(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!caller.isAdmin && !caller.isAgent) {return adminOnly()}

  try {
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).agents) {
      if (caller.isAgent) {return NextResponse.json(NEEDS_AGENTS_MIGRATION, { status: 409 })}
      return NextResponse.json({ approvals: [], total: 0, ready: false })
    }
    const sp = request.nextUrl.searchParams
    const limit = Math.min(Math.max(Number(sp.get('limit')) || 50, 1), MAX_LIMIT)
    const offset = Math.max(Number(sp.get('offset')) || 0, 0)
    const statusParam = sp.get('status') ?? 'pending'
    const status = statusParam === 'all' ? null : pick(statusParam, APPROVAL_STATUSES) ?? 'pending'
    const type = pick(sp.get('type'), APPROVAL_TYPES)
    const priority = pick(sp.get('priority'), APPROVAL_PRIORITIES)

    if (caller.isAgent) {
      const since = sp.get('since')
      let q = supabase.from('approvals')
        .select('id, type, agent, priority, lead_type, lead_id, contact_id, partner_id, mailbox_id, thread_ref, subject, draft, original_draft, status, decided_at, decision_note, context, payload, dedupe_key')
        .eq('agent', caller.agentName ?? '')
        .order('decided_at', { ascending: true, nullsFirst: false })
        .range(offset, offset + limit - 1)
      q = status ? q.eq('status', status) : q
      if (since && !Number.isNaN(Date.parse(since))) {q = q.gt('decided_at', new Date(since).toISOString())}
      const { data, error } = await q
      if (error) {throw error}
      return NextResponse.json({ approvals: data ?? [] })
    }

    let q = supabase.from('approvals').select('*', { count: 'exact' })
    if (status) {q = q.eq('status', status)}
    if (type) {q = q.eq('type', type)}
    if (priority) {q = q.eq('priority', priority)}
    const agent = sp.get('agent')
    if (agent) {q = q.eq('agent', agent.slice(0, 50))}
    // Pending: opt-outs, urgent, normal; deferred items (queue rules) after the rest of their priority.
    const deferredOrder = status === 'pending' && (await queueReady(supabase))
    if (deferredOrder) {q = q.order('priority_rank', { ascending: true }).order('deferred_count', { ascending: true })}
    q = status === 'pending'
      ? (deferredOrder ? q : q.order('priority_rank', { ascending: true })).order('created_at', { ascending: true })
      : q.order('decided_at', { ascending: false, nullsFirst: false }).order('created_at', { ascending: false })
    const { data, error, count } = await q.range(offset, offset + limit - 1)
    if (error) {throw error}
    const rows = (data ?? []) as ApprovalRow[]

    // Names for the CRM links.
    const names = new Map<string, string>()
    const creatorIds = rows.map((r) => r.lead_id).filter((id): id is string => !!id && leadTypeFromId(id) === 'creator')
    const brandIds = rows.map((r) => r.lead_id).filter((id): id is string => !!id && leadTypeFromId(id) === 'brand')
    const [creators, brands, pendingRows, team, cost, agentsRes, queue] = await Promise.all([
      creatorIds.length ? supabase.from('outreach_creators').select('lead_id, name, email').in('lead_id', creatorIds) : Promise.resolve({ data: [], error: null }),
      brandIds.length ? supabase.from('outreach_brands').select('lead_id, company, domain').in('lead_id', brandIds) : Promise.resolve({ data: [], error: null }),
      supabase.from('approvals').select('priority').eq('status', 'pending').limit(5000),
      loadTeam(supabase),
      monthToDateCost(supabase),
      supabase.from('approvals').select('agent').limit(1000),
      // Never fails the list: the summary is information only.
      queueSummary(supabase).catch((e: unknown) => { captureError(e, { route: 'approvals:queue-summary' }); return null }),
    ])
    for (const r of [creators, brands, pendingRows, agentsRes]) {if (r.error) {throw r.error}}
    for (const c of (creators.data ?? []) as { lead_id: string; name: string | null; email: string | null }[]) {names.set(c.lead_id, c.name || c.email || c.lead_id)}
    for (const b of (brands.data ?? []) as { lead_id: string; company: string | null; domain: string | null }[]) {names.set(b.lead_id, b.company || b.domain || b.lead_id)}
    const pending = { opt_out: 0, urgent: 0, normal: 0 }
    for (const p of (pendingRows.data ?? []) as { priority: keyof typeof pending }[]) {pending[p.priority] = (pending[p.priority] ?? 0) + 1}
    const people = teamNameMap(team)
    // Shortlists: each creator's vetting today, so the card shows who blocks approval.
    const shortlistIds = rows.filter((r) => r.type === 'shortlist')
      .flatMap((r) => (Array.isArray(r.payload?.creator_lead_ids) ? (r.payload.creator_lead_ids as unknown[]) : []))
      .filter((x): x is string => typeof x === 'string')
    const vetting = shortlistIds.length ? await vettingSummaries(supabase, shortlistIds) : null
    const shortlistVetting = (r: ApprovalRow) => {
      if (r.type !== 'shortlist' || !vetting) {return undefined}
      const ids = Array.isArray(r.payload?.creator_lead_ids) ? (r.payload.creator_lead_ids as unknown[]).filter((x): x is string => typeof x === 'string') : []
      return Object.fromEntries(ids.map((id) => [id, vetting.get(id)]))
    }

    // Post drafts: where the post stands now (approved, posted with its link, a newer version...).
    const postIds = rows.filter((r) => r.type === 'post_draft' && typeof r.payload?.post_draft_id === 'string').map((r) => String(r.payload.post_draft_id))
    const posts = new Map<string, { status: string; posted_url: string | null; version: number; approval_id: string | null }>()
    if (postIds.length) {
      const { data: pd, error: pdErr } = await supabase.from('post_drafts').select('id, status, posted_url, version, approval_id').in('id', postIds)
      if (pdErr) {throw pdErr}
      for (const p of (pd ?? []) as { id: string; status: string; posted_url: string | null; version: number; approval_id: string | null }[]) {posts.set(p.id, p)}
    }

    return NextResponse.json({
      ready: true,
      approvals: rows.map((r) => ({
        ...r,
        lead_name: r.lead_id ? names.get(r.lead_id) ?? r.context?.lead_name ?? null : r.context?.lead_name ?? null,
        decided_by_name: r.decided_by ? people.get(r.decided_by) ?? null : null,
        shortlist_vetting: shortlistVetting(r),
        post: r.type === 'post_draft' ? posts.get(String(r.payload?.post_draft_id ?? '')) ?? null : undefined,
      })),
      total: count ?? rows.length,
      pending,
      agents: [...new Set(((agentsRes.data ?? []) as { agent: string }[]).map((a) => a.agent))].sort(),
      cost,
      queue,
    })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/outreach/approvals' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

// POST (agents, scope approvals:write): add an item to the queue. The
// agent comes from its key, never from the body. A dedupe_key already in
// the queue answers 200 with the existing item (re-runs are safe).
export async function POST(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (!caller.isAgent || !caller.agentName) {return NextResponse.json({ error: 'Only agents add approval items' }, { status: 403 })}

  try {
    const parsed = approvalCreateSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {
      return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })
    }
    const supabase = createServerSupabase()
    if (!(await outreachFeatures(supabase)).agents) {return NextResponse.json(NEEDS_AGENTS_MIGRATION, { status: 409 })}
    const input = parsed.data
    // SEO proposals, briefs, Tier 4 tasks and seed changes are created only by
    // the SEO routes (/api/admin/seo/*), which check tiers and limits first.
    if (isSeoOnlyItem(input)) {
      return NextResponse.json({ error: 'Add SEO items through /api/admin/seo/proposals or /api/admin/seo/briefs' }, { status: 400 })
    }
    // Post drafts come only through /api/admin/posts/drafts (writing and name
    // checks first); the posting agent adds nothing here but questions.
    if (input.type === 'post_draft' || input.type === 'post') {
      return NextResponse.json({ error: 'Add post drafts through /api/admin/posts/drafts' }, { status: 400 })
    }
    // Emails come only from the sending planner (fixed templates, every check first).
    if (input.type === 'outreach_email') {
      return NextResponse.json({ error: 'Emails are drafted by /api/admin/outreach/sending/plan' }, { status: 400 })
    }
    if (caller.agentName === 'posting' && input.type !== 'question') {
      return NextResponse.json({ error: 'The posting agent adds only questions here' }, { status: 403 })
    }

    // The lead must exist and match its type.
    if (input.lead_id) {
      const t = input.lead_type === 'partner' ? (/^P-\d+$/.test(input.lead_id) ? 'partner' : null) : leadTypeFromId(input.lead_id)
      if (!t || t !== input.lead_type) {return NextResponse.json({ error: 'lead_type and lead_id do not match' }, { status: 400 })}
      const table = t === 'creator' ? 'outreach_creators' : t === 'brand' ? 'outreach_brands' : 'outreach_partners'
      const { data, error } = await supabase.from(table).select(t === 'partner' ? 'partner_id' : 'lead_id').eq(t === 'partner' ? 'partner_id' : 'lead_id', input.lead_id).maybeSingle()
      if (error) {throw error}
      if (!data) {return NextResponse.json({ error: 'Lead not found' }, { status: 404 })}
    }

    const check = checkApprovalPayload({ type: input.type, lead_type: input.lead_type, lead_id: input.lead_id }, input.payload, PARTNER_LISTS)
    if (!check.ok) {return NextResponse.json({ error: check.error, fields: { payload: [check.error] } }, { status: 400 })}

    // Creators blocked from campaigns: no shortlist, reply, Database update or
    // partner link for them. Opt-outs, status changes and questions still come in.
    const touched = approvalCreatorIds({ type: input.type, lead_type: input.lead_type, lead_id: input.lead_id, payload: check.payload ?? input.payload })
    if (touched.length > 0) {
      const blocked = await blockedLeadIds(supabase, await outreachFeatures(supabase), touched)
      if (blocked.length > 0) {
        return NextResponse.json({ error: blockedApprovalMessage(input.type, blocked), code: 'outreach_blocked', blocked }, { status: 409 })
      }
    }

    // A shortlist takes only creators with a green or amber vetting check
    // from the last 90 days: leave the others out, or get them vetted first.
    if (input.type === 'shortlist') {
      if (!(await outreachFeatures(supabase)).vetting) {return NextResponse.json(NEEDS_VETTING_MIGRATION, { status: 409 })}
      const vetted = await checkShortlistVetting(supabase, (check.payload?.creator_lead_ids as string[] | undefined) ?? [])
      if (!vetted.ok) {
        return NextResponse.json({ error: 'Every creator on a shortlist needs a green or amber vetting check from the last 90 days', code: 'outreach_unvetted', missing: vetted.missing }, { status: 409 })
      }
    }

    if (input.dedupe_key) {
      const { data: existing, error } = await supabase.from('approvals').select('id, status').eq('dedupe_key', input.dedupe_key).maybeSingle()
      if (error) {throw error}
      if (existing) {return NextResponse.json({ message: 'Already in the queue', approval: existing, duplicate: true })}
    }

    // Queue caps (src/lib/queue/rules.ts): at 25 waiting approvals new drafts
    // pause, at 15 creator replies creator-reply drafts pause. Opt-outs,
    // brand replies, urgent items and CRM changes always come in.
    const gate = generationAllowed({
      type: input.type, agent: caller.agentName, priority: input.priority, lead_type: input.lead_type ?? null,
      payload: input.payload, context: input.context,
    }, await queueCounts(supabase))
    if (!gate.ok) {return NextResponse.json({ error: gate.reason, code: gate.code }, { status: 409 })}

    const { data, error } = await supabase.from('approvals').insert({
      type: input.type,
      agent: caller.agentName,
      priority: input.priority,
      lead_type: input.lead_type ?? null,
      lead_id: input.lead_id ?? null,
      contact_id: input.contact_id ?? null,
      partner_id: input.partner_id ?? null,
      mailbox_id: input.mailbox_id ?? null,
      thread_ref: input.thread_ref ?? null,
      subject: input.subject ?? null,
      draft: input.draft ?? null,
      original_draft: input.draft ?? null,
      attachment: input.attachment ?? null,
      note: input.note ?? null,
      context: input.context,
      payload: check.payload ?? {},
      run_id: input.run_id ?? null,
      key_id: caller.agentKeyId,
      dedupe_key: input.dedupe_key ?? null,
    }).select('*').single()
    if (error) {
      if (error.code === '23505') {return NextResponse.json({ message: 'Already in the queue', duplicate: true })}
      if (error.code === '23503') {return NextResponse.json({ error: 'Unknown mailbox or run' }, { status: 400 })}
      throw error
    }
    const row = data as ApprovalRow

    // STOP, "remove me", unsubscribe: on the do-not-contact list at once,
    // nothing sent back (no confirmation email). The lead goes to opted_out,
    // which cancels its unsent emails. The item stays on Approvals as done,
    // and the instant alert still goes out. If it can't apply, it waits as a
    // pending item with the reason, first in the queue.
    if (row.type === 'opt_out' && caller.agentName === 'outreach') {
      try {
        const result = await applyApproval(supabase, row, caller.userId)
        const now = new Date().toISOString()
        const { data: done, error: doneErr } = await supabase.from('approvals').update({
          status: 'approved', decided_by: caller.userId, decided_at: now, applied_at: now, apply_result: result,
          decision_note: 'Applied when it arrived: opt-outs go on the do-not-contact list at once, with no reply.', updated_at: now,
        }).eq('id', row.id).eq('status', 'pending').select('id, status').single()
        if (doneErr) {throw doneErr}
        return NextResponse.json({ message: 'Opt-out applied', approval: done, applied: true }, { status: 201 })
      } catch (err) {
        const known = err instanceof ApplyError
        if (!known) {captureError(err, { route: 'POST /api/admin/outreach/approvals', step: 'opt_out apply', id: row.id })}
        await supabase.from('approvals').update({
          apply_error: known ? err.message : 'Could not apply the opt-out. Approve it to try again.', updated_at: new Date().toISOString(),
        }).eq('id', row.id)
        return NextResponse.json({ message: 'Added to the approval queue', approval: { id: row.id, status: row.status }, applied: false }, { status: 201 })
      }
    }
    return NextResponse.json({ message: 'Added to the approval queue', approval: { id: row.id, status: row.status } }, { status: 201 })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/outreach/approvals' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
