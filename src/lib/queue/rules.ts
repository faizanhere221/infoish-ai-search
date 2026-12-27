// Queue limits and stale-item rules (docs/infoishai-agent-system-hybrid-v4-1-amendment.md
// section 3). Pure, no imports: the app, scripts/seo-check.mjs and the
// runner (agents/outreach) use it.
//
// Faizan is the only approver, so queues are capped: at a cap the agents
// generate less, and low-value items expire instead of piling up. Nothing
// is sent or published by expiry; an expired item is closed with a reason.

export const QUEUE_CAPS = {
  actionable: 25, // every pending approval except reports
  creator_replies: 15,
  seo_tier1: 5,
  seo_briefs: 3,
  blog_drafts: 2, // drafts waiting to publish
  seed_pending: 1,
} as const

export const CREATOR_REPLY_STALE_HOURS = 72
// Tier 1 proposals expire after 14 days and briefs after 21
// (PROPOSAL_EXPIRY_DAYS / BRIEF_EXPIRY_DAYS in src/lib/seo/shadow.ts, stored
// as expires_at when they are made).

// Why an item closed without a person deciding it (approvals.closed_reason).
export const CLOSED_REASONS = ['expired', 'stale_low_value', 'superseded'] as const
export type ClosedReason = (typeof CLOSED_REASONS)[number]

export type QueueKind =
  | 'opt_out' | 'brand_reply' | 'creator_reply' | 'crm_change' | 'seo_tier1' | 'seo_brief' | 'seed' | 'report' | 'other'

export interface QueueItem {
  type: string
  agent: string
  priority: string
  lead_type: string | null
  payload?: Record<string, unknown> | null
  context?: Record<string, unknown> | null
}

// Reply categories with a revenue path (rates, a negotiation, a manager
// with creators, a new inbound lead): never closed as low value.
export const REVENUE_CATEGORIES = ['rates_shared', 'negotiation', 'partner_manager', 'inbound_new'] as const

const BRAND_SENDERS = ['brand', 'agency_or_manager']

export function queueKind(i: QueueItem): QueueKind {
  if (i.priority === 'opt_out' || i.type === 'opt_out') {return 'opt_out'}
  if (i.type === 'report') {return 'report'}
  if (i.type === 'seo_proposal' && Number(i.payload?.tier) === 1) {return 'seo_tier1'}
  if (i.type === 'brief') {return 'seo_brief'}
  if (i.type === 'rule_change' && i.payload?.seed_id) {return 'seed'}
  if (i.agent === 'outreach') {
    const sender = String(i.context?.sender_kind ?? '')
    if (i.lead_type === 'brand' || (i.lead_type === null && BRAND_SENDERS.includes(sender))) {return 'brand_reply'}
    // CRM changes are logging: never capped (status, Database, partner link).
    if (['status_change', 'database_update', 'partner_link'].includes(i.type)) {return 'crm_change'}
    if (i.type === 'reply' || i.type === 'question') {return 'creator_reply'}
  }
  return 'other'
}

/** Never capped, deferred or expired: opt-outs, brand replies, urgent items, CRM changes. */
export function isProtected(kind: QueueKind, priority: string): boolean {
  return kind === 'opt_out' || kind === 'brand_reply' || kind === 'crm_change' || priority === 'urgent' || priority === 'opt_out'
}

export interface QueueCounts {
  actionable: number
  creator_replies: number
}

export type GenerationDecision = { ok: true } | { ok: false; code: 'queue_full'; reason: string }

/** May an agent add this item now? (POST /api/admin/outreach/approvals). */
export function generationAllowed(i: QueueItem, c: QueueCounts): GenerationDecision {
  const kind = queueKind(i)
  if (isProtected(kind, i.priority) || kind === 'report') {return { ok: true }}
  if (c.actionable >= QUEUE_CAPS.actionable) {
    return { ok: false, code: 'queue_full', reason: `${c.actionable} approvals are waiting (cap ${QUEUE_CAPS.actionable}): new drafts pause until the queue is shorter. Brand replies and opt-outs still come in.` }
  }
  if (kind === 'creator_reply' && c.creator_replies >= QUEUE_CAPS.creator_replies) {
    return { ok: false, code: 'queue_full', reason: `${c.creator_replies} creator replies are waiting (cap ${QUEUE_CAPS.creator_replies}): creator-reply drafting pauses. Logging and opt-outs continue.` }
  }
  return { ok: true }
}

/** Low value: a creator reply with no revenue category and no deadline. */
export function isLowValue(i: QueueItem): boolean {
  if (queueKind(i) !== 'creator_reply' || i.priority !== 'normal') {return false}
  const category = String(i.context?.category ?? '')
  if ((REVENUE_CATEGORIES as readonly string[]).includes(category)) {return false}
  return !i.context?.deadline && !i.payload?.deadline
}

export interface AgeingItem extends QueueItem {
  status: string
  created_at: string
  deferred_count: number
  deferred_at: string | null
}

export type ExpiryAction = 'none' | 'defer' | 'close_stale'

/**
 * Default defer, then reject (section 3): a creator reply waiting 72 hours
 * is deferred once (its draft needs a fresh look); a low-value one still
 * waiting 72 hours after that closes as stale_low_value. Revenue and
 * deadline items are deferred (flagged) but never closed.
 */
export function creatorReplyAction(i: AgeingItem, now: Date): ExpiryAction {
  if (i.status !== 'pending' || queueKind(i) !== 'creator_reply' || isProtected('creator_reply', i.priority)) {return 'none'}
  const since = Date.parse(i.deferred_count > 0 && i.deferred_at ? i.deferred_at : i.created_at)
  if (!Number.isFinite(since) || now.getTime() - since < CREATOR_REPLY_STALE_HOURS * 3_600_000) {return 'none'}
  if (i.deferred_count === 0) {return 'defer'}
  return isLowValue(i) ? 'close_stale' : 'none'
}

export const CLOSED_NOTES: Record<ClosedReason, string> = {
  expired: 'Expired: not decided in time. Nothing was sent or published.',
  stale_low_value: 'Closed as stale_low_value: a low-value draft waited past its deferral. Nothing was sent.',
  superseded: 'Superseded by a newer version.',
}

export interface QueueSummary {
  pending: { actionable: number; creator_replies: number; seo_tier1: number; seo_briefs: number; blog_drafts: number; seed_pending: number }
  caps: typeof QUEUE_CAPS
  last_24h: { expired: number; deferred: number; stale_low_value: number; superseded: number }
}

/** Briefing lines: queues at or over their cap, and what closed or deferred in the last day. */
export function queueLines(s: QueueSummary): string[] {
  const out: string[] = []
  const labels: Record<keyof QueueSummary['pending'], string> = {
    actionable: 'Approvals', creator_replies: 'Creator replies', seo_tier1: 'SEO Tier 1 proposals', seo_briefs: 'SEO briefs',
    blog_drafts: 'Blog drafts waiting to publish', seed_pending: 'Seed versions',
  }
  for (const k of Object.keys(labels) as (keyof QueueSummary['pending'])[]) {
    if (s.pending[k] >= s.caps[k]) {out.push(`Queue full: ${labels[k]} ${s.pending[k]} of ${s.caps[k]}, new ones pause.`)}
  }
  const l = s.last_24h
  if (l.expired || l.deferred || l.stale_low_value || l.superseded) {
    out.push(`Queue last 24 hours: ${l.expired} expired, ${l.deferred} deferred, ${l.stale_low_value} closed as stale, ${l.superseded} superseded.`)
  }
  return out
}
