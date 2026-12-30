import { createServerSupabase } from '@/lib/db'
import { SEO_SCHEMA } from '@/lib/seo/server'
import {
  CLOSED_NOTES, creatorReplyAction, isLateReply, QUEUE_CAPS, queueKind, type AgeingItem, type QueueCounts, type QueueItem, type QueueSummary,
} from '@/lib/queue/rules'

type Supabase = ReturnType<typeof createServerSupabase>

// Queue caps and expiry, the server part (rules in src/lib/queue/rules.ts).
// Deferral and closed reasons need supabase/approval_queue_migration.sql
// (seo_schema_version 10); the caps and the SEO expiry work before it.

export const QUEUE_VERSION = SEO_SCHEMA.queue

export async function queueReady(supabase: Supabase): Promise<boolean> {
  const { data, error } = await supabase.rpc('seo_schema_version')
  if (error) {return false}
  return (typeof data === 'number' ? data : Number(data) || 0) >= QUEUE_VERSION
}

// Only the fields the rules read: never the thread text in context.
const PENDING_FIELDS = 'id, type, agent, priority, lead_type, status, created_at, tier:payload->>tier, seed_id:payload->>seed_id, sender_kind:context->>sender_kind, category:context->>category, deadline:context->>deadline'

interface PendingRow {
  id: string; type: string; agent: string; priority: string; lead_type: string | null; status: string; created_at: string
  tier: string | null; seed_id: string | null; sender_kind: string | null; category: string | null; deadline: string | null
  deferred_count?: number; deferred_at?: string | null
}

function toItem(r: PendingRow): AgeingItem {
  return {
    type: r.type, agent: r.agent, priority: r.priority, lead_type: r.lead_type, status: r.status, created_at: r.created_at,
    payload: { tier: r.tier, seed_id: r.seed_id },
    context: { sender_kind: r.sender_kind, category: r.category, deadline: r.deadline },
    deferred_count: r.deferred_count ?? 0, deferred_at: r.deferred_at ?? null,
  }
}

async function pendingRows(supabase: Supabase, ready: boolean): Promise<PendingRow[]> {
  const { data, error } = await supabase.from('approvals')
    .select(ready ? `${PENDING_FIELDS}, deferred_count, deferred_at` : PENDING_FIELDS)
    .eq('status', 'pending').order('created_at', { ascending: true }).limit(5000)
  if (error) {throw error}
  return (data ?? []) as unknown as PendingRow[]
}

export function countQueue(items: QueueItem[]): QueueCounts & { seo_tier1: number; seo_briefs: number; seed_pending: number; post_drafts: number } {
  const c = { actionable: 0, creator_replies: 0, seo_tier1: 0, seo_briefs: 0, seed_pending: 0, post_drafts: 0 }
  for (const i of items) {
    const k = queueKind(i)
    if (k !== 'report' && k !== 'post_draft' && k !== 'email') {c.actionable++}
    if (k === 'creator_reply') {c.creator_replies++}
    if (k === 'seo_tier1') {c.seo_tier1++}
    if (k === 'seo_brief') {c.seo_briefs++}
    if (k === 'seed') {c.seed_pending++}
    if (k === 'post_draft') {c.post_drafts++}
  }
  return c
}

export async function queueCounts(supabase: Supabase): Promise<ReturnType<typeof countQueue>> {
  return countQueue((await pendingRows(supabase, false)).map(toItem))
}

export async function queueSummary(supabase: Supabase, now = new Date()): Promise<QueueSummary> {
  const ready = await queueReady(supabase)
  const counts = countQueue((await pendingRows(supabase, ready)).map(toItem))
  const { count: drafts, error: dErr } = await supabase.from('blog_posts').select('id', { count: 'exact', head: true }).eq('status', 'pending_review')
  if (dErr) {throw dErr}
  const last = { expired: 0, deferred: 0, stale_low_value: 0, superseded: 0 }
  if (ready) {
    const since = new Date(now.getTime() - 86_400_000).toISOString()
    const [closed, deferred] = await Promise.all([
      supabase.from('approvals').select('closed_reason').not('closed_reason', 'is', null).gte('decided_at', since).limit(5000),
      supabase.from('approvals').select('id', { count: 'exact', head: true }).gte('deferred_at', since),
    ])
    if (closed.error) {throw closed.error}
    if (deferred.error) {throw deferred.error}
    for (const r of (closed.data ?? []) as { closed_reason: keyof typeof last }[]) {last[r.closed_reason] = (last[r.closed_reason] ?? 0) + 1}
    last.deferred = deferred.count ?? 0
  }
  return {
    pending: { ...counts, blog_drafts: drafts ?? 0 },
    caps: QUEUE_CAPS,
    last_24h: last,
    ...(ready ? { pending_drafts: await pendingDraftCounts(supabase, now) } : {}),
  }
}

/** Creator replies waiting to be drafted (outreach_pending_drafts). */
export async function pendingDraftCounts(supabase: Supabase, now = new Date()): Promise<NonNullable<QueueSummary['pending_drafts']>> {
  const { data, error } = await supabase.from('outreach_pending_drafts').select('received_at')
    .eq('status', 'waiting').order('received_at', { ascending: true }).limit(5000)
  if (error) {throw error}
  const rows = (data ?? []) as { received_at: string | null }[]
  return { waiting: rows.length, late: rows.filter((r) => isLateReply(r.received_at, now)).length, oldest_at: rows[0]?.received_at ?? null }
}

// Drafted / dropped rows are kept this long for the record, then removed.
export const PENDING_DRAFT_KEEP_DAYS = 30

/** Closes pending approval items (no person decided): status rejected with the reason. */
async function closeApprovals(supabase: Supabase, ids: string[], reason: keyof typeof CLOSED_NOTES, ready: boolean, now: string): Promise<number> {
  let n = 0
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await supabase.from('approvals')
      .update({ status: 'rejected', decision_note: CLOSED_NOTES[reason], decided_at: now, updated_at: now, ...(ready ? { closed_reason: reason } : {}) })
      .in('id', ids.slice(i, i + 200)).eq('status', 'pending').select('id')
    if (error) {throw error}
    n += (data ?? []).length
  }
  return n
}

export interface ExpiryResult { tier1_expired: number; briefs_expired: number; deferred: number; stale_low_value: number; pending_drafts_removed: number; brief_claims_released: number }

/**
 * The daily expiry (/api/cron/daily-summary): Tier 1 proposals past 14
 * days and briefs past 21 days close as expired; creator replies waiting
 * 72 hours defer once, low-value ones still waiting 72 hours later close
 * as stale_low_value. Brand replies and opt-outs never expire. Every update
 * is conditional on the item still pending, so a decision in between wins.
 */
export async function runQueueExpiry(supabase: Supabase, now = new Date()): Promise<ExpiryResult> {
  const ready = await queueReady(supabase)
  const iso = now.toISOString()
  const out: ExpiryResult = { tier1_expired: 0, briefs_expired: 0, deferred: 0, stale_low_value: 0, pending_drafts_removed: 0, brief_claims_released: 0 }

  // SEO Tier 1 proposals (expires_at set at propose, 14 days). Shadow rows have no approval and stay for scoring.
  const { data: props, error: pErr } = await supabase.from('seo_proposals').select('id, approval_id')
    .eq('status', 'pending').eq('tier', 1).eq('shadow', false).lt('expires_at', iso).limit(500)
  if (pErr) {throw pErr}
  if (props?.length) {
    const { data: closed, error } = await supabase.from('seo_proposals').update({ status: 'rejected', decided_at: iso })
      .in('id', props.map((p) => p.id)).eq('status', 'pending').select('id, approval_id')
    if (error) {throw error}
    out.tier1_expired = (closed ?? []).length
    await closeApprovals(supabase, (closed ?? []).map((p) => p.approval_id).filter((id): id is string => !!id), 'expired', ready, iso)
  }

  // SEO briefs not approved within 21 days.
  const { data: briefs, error: bErr } = await supabase.from('seo_briefs').select('id, approval_id')
    .eq('status', 'proposed').eq('shadow', false).lt('expires_at', iso).limit(500)
  if (bErr) {throw bErr}
  if (briefs?.length) {
    const { data: closed, error } = await supabase.from('seo_briefs').update({ status: 'rejected' })
      .in('id', briefs.map((b) => b.id)).eq('status', 'proposed').select('id, approval_id')
    if (error) {throw error}
    out.briefs_expired = (closed ?? []).length
    await closeApprovals(supabase, (closed ?? []).map((b) => b.approval_id).filter((id): id is string => !!id), 'expired', ready, iso)
  }

  // Creator replies: defer once, then close the low-value ones (needs the migration).
  if (ready) {
    const rows = await pendingRows(supabase, true)
    const defer: string[] = []
    const stale: string[] = []
    for (const r of rows) {
      const a = creatorReplyAction(toItem(r), now)
      if (a === 'defer') {defer.push(r.id)}
      if (a === 'close_stale') {stale.push(r.id)}
    }
    for (let i = 0; i < defer.length; i += 200) {
      const { data, error } = await supabase.from('approvals').update({ deferred_count: 1, deferred_at: iso, updated_at: iso })
        .in('id', defer.slice(i, i + 200)).eq('status', 'pending').eq('deferred_count', 0).select('id')
      if (error) {throw error}
      out.deferred += (data ?? []).length
    }
    out.stale_low_value = await closeApprovals(supabase, stale, 'stale_low_value', ready, iso)

    // Pending drafts already drafted or dropped: kept 30 days, then removed.
    const cutoff = new Date(now.getTime() - PENDING_DRAFT_KEEP_DAYS * 86_400_000).toISOString()
    const { data: gone, error: gErr } = await supabase.from('outreach_pending_drafts').delete()
      .neq('status', 'waiting').lt('done_at', cutoff).select('id')
    if (gErr) {throw gErr}
    out.pending_drafts_removed = (gone ?? []).length
  }

  // Brief claims past their expiry (seo_brief_claims_migration.sql, schema 12):
  // logged on the claim row; the brief returns to approved when no draft waits.
  const { data: v } = await supabase.rpc('seo_schema_version')
  if ((Number(v) || 0) >= SEO_SCHEMA.briefClaims) {
    const { data: released, error: rErr } = await supabase.rpc('seo_release_expired_claims', { p_brief_id: null })
    if (rErr) {throw rErr}
    out.brief_claims_released = Number(released) || 0
  }
  return out
}

/**
 * One pending seed at a time (section 3): a newer proposal supersedes the
 * older pending ones and closes their approval items. A superseded seed
 * was never approved, so it can never be made active again.
 */
export async function supersedePendingSeeds(supabase: Supabase, keepSeedId: string): Promise<number> {
  const { data: older, error } = await supabase.from('seo_seeds').update({ status: 'superseded' })
    .eq('status', 'proposed').neq('id', keepSeedId).select('id, approval_id')
  if (error) {throw error}
  const ids = (older ?? []).map((s) => s.approval_id as string | null).filter((id): id is string => !!id)
  if (ids.length) {await closeApprovals(supabase, ids, 'superseded', await queueReady(supabase), new Date().toISOString())}
  return (older ?? []).length
}
