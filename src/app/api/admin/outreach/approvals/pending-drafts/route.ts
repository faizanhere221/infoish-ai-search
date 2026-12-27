import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { isLateReply, PENDING_DRAFT_LATE_DAYS } from '@/lib/queue/rules'
import { queueReady } from '@/lib/queue/server'
import { adminOnly, getOutreachCaller, unauthorized, type OutreachCaller } from '@/lib/outreach/server'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store'

// /api/admin/outreach/approvals/pending-drafts: creator replies Agent 5 did
// not draft because the queue was full (outreach_pending_drafts, needs
// supabase/approval_queue_migration.sql). Only where each message is, never
// its text. GET: admins and the outreach agent (approvals:read). POST / PATCH:
// the outreach agent only (approvals:write); other agent keys get 403.

const FIELDS = 'id, lead_id, mailbox_id, folder, uidvalidity, uid, message_id, received_at, status, note, approval_id, created_at, done_at'

function outreachAgentOnly(caller: OutreachCaller): NextResponse | null {
  if (caller.isAgent && caller.agentName === 'outreach') {return null}
  return NextResponse.json({ error: 'Only the outreach agent saves pending drafts' }, { status: 403 })
}

function needsMigration() {
  return NextResponse.json({ error: 'Run supabase/approval_queue_migration.sql in the Supabase SQL Editor first.', code: 'queue_migration_needed' }, { status: 409 })
}

export async function GET(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  if (caller.isAgent) {
    const denied = outreachAgentOnly(caller)
    if (denied) {return denied}
  } else if (!caller.isAdmin) {return adminOnly()}
  try {
    const supabase = createServerSupabase()
    if (!(await queueReady(supabase))) {return NextResponse.json({ ready: false, pending_drafts: [], late_days: PENDING_DRAFT_LATE_DAYS })}
    const status = request.nextUrl.searchParams.get('status') === 'done' ? 'done' : 'waiting'
    const limit = Math.min(Math.max(Number(request.nextUrl.searchParams.get('limit')) || 200, 1), 500)
    let q = supabase.from('outreach_pending_drafts').select(FIELDS)
    q = status === 'waiting' ? q.eq('status', 'waiting').order('received_at', { ascending: true }) : q.neq('status', 'waiting').order('done_at', { ascending: false })
    const { data, error } = await q.limit(limit)
    if (error) {throw error}
    const rows = (data ?? []) as { lead_id: string; received_at: string | null }[]
    const ids = [...new Set(rows.map((r) => r.lead_id))]
    const names = new Map<string, string | null>()
    if (ids.length && !caller.isAgent) {
      const { data: leads, error: lErr } = await supabase.from('outreach_creators').select('lead_id, name').in('lead_id', ids)
      if (lErr) {throw lErr}
      for (const l of leads ?? []) {names.set(l.lead_id as string, (l.name as string | null) ?? null)}
    }
    const now = new Date()
    return NextResponse.json({
      ready: true,
      late_days: PENDING_DRAFT_LATE_DAYS,
      pending_drafts: rows.map((r) => ({ ...r, lead_name: names.get(r.lead_id) ?? null, late: isLateReply(r.received_at, now) })),
    })
  } catch (err) {
    captureError(err, { route: 'GET /api/admin/outreach/approvals/pending-drafts' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

const itemSchema = z.object({
  lead_id: z.string().min(1).max(255),
  mailbox_id: z.string().min(1).max(255),
  folder: z.string().min(1).max(255),
  uidvalidity: z.string().min(1).max(40),
  uid: z.number().int().positive(),
  message_id: z.string().max(1000).nullable().optional(),
  received_at: z.string().datetime({ offset: true }).nullable().optional(),
})
const postSchema = z.object({ run_id: z.string().max(255).nullable().optional(), items: z.array(itemSchema).min(1).max(50) })

// POST: save replies the run could not draft. A message already saved is left as it is.
export async function POST(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  const denied = outreachAgentOnly(caller)
  if (denied) {return denied}
  try {
    const parsed = postSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })}
    const supabase = createServerSupabase()
    if (!(await queueReady(supabase))) {return needsMigration()}
    const rows = parsed.data.items.map((i) => ({
      lead_id: i.lead_id, mailbox_id: i.mailbox_id, folder: i.folder, uidvalidity: i.uidvalidity, uid: i.uid,
      message_id: i.message_id ?? null, received_at: i.received_at ?? null, run_id: parsed.data.run_id ?? null,
    }))
    const { data, error } = await supabase.from('outreach_pending_drafts')
      .upsert(rows, { onConflict: 'mailbox_id,folder,uidvalidity,uid', ignoreDuplicates: true }).select('id')
    if (error) {
      if (error.code === '23503') {return NextResponse.json({ error: 'Unknown creator lead or run' }, { status: 400 })}
      throw error
    }
    return NextResponse.json({ message: 'Saved', saved: (data ?? []).length })
  } catch (err) {
    captureError(err, { route: 'POST /api/admin/outreach/approvals/pending-drafts' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}

const patchSchema = z.object({
  ids: z.array(z.string().min(1).max(255)).min(1).max(100),
  status: z.enum(['drafted', 'dropped']),
  approval_id: z.string().max(255).nullable().optional(),
  note: z.string().max(500).nullable().optional(),
})

// PATCH: mark waiting rows drafted (with the approval item) or dropped (no reply needed after all).
export async function PATCH(request: NextRequest) {
  const caller = getOutreachCaller(request)
  if (!caller) {return unauthorized()}
  const denied = outreachAgentOnly(caller)
  if (denied) {return denied}
  try {
    const parsed = patchSchema.safeParse(await request.json().catch(() => null))
    if (!parsed.success) {return NextResponse.json({ error: 'Invalid input', fields: parsed.error.flatten().fieldErrors }, { status: 400 })}
    const supabase = createServerSupabase()
    if (!(await queueReady(supabase))) {return needsMigration()}
    const { data, error } = await supabase.from('outreach_pending_drafts')
      .update({ status: parsed.data.status, approval_id: parsed.data.approval_id ?? null, note: parsed.data.note ?? null, done_at: new Date().toISOString() })
      .in('id', parsed.data.ids).eq('status', 'waiting').select('id')
    if (error) {
      if (error.code === '23503') {return NextResponse.json({ error: 'Unknown approval item' }, { status: 400 })}
      throw error
    }
    return NextResponse.json({ message: 'Updated', updated: (data ?? []).length })
  } catch (err) {
    captureError(err, { route: 'PATCH /api/admin/outreach/approvals/pending-drafts' })
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
