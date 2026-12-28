// Creator blocks: "Block from campaigns". Pure rules, no imports, tested by
// scripts/outreach-check.mjs. Separate from do-not-contact: a blocked creator
// still writes to us, opts out and bounces, and those are recorded.
//
// Admins block and unblock (with a reason and a date). Every staff member sees
// the "Blocked" badge; only admins see the reason, note and who blocked. Never
// on public pages, never in an export or a text that goes to a brand.

export const BLOCK_REASONS = ['paid_engagement', 'not_real_presenter', 'other'] as const
export type BlockReason = (typeof BLOCK_REASONS)[number]

export const BLOCK_REASON_LABELS: Record<BlockReason, string> = {
  paid_engagement: 'Paid engagement / fake views',
  not_real_presenter: 'Not a real presenter',
  other: 'Other',
}

export const BLOCK_NOTE_MAX = 1000

// A creator_blocks row (an active one: unblocked_at is null).
export interface CreatorBlock {
  id: string
  lead_id: string | null
  profile_url_norm: string | null
  reason: BlockReason
  note: string | null
  blocked_on: string
  blocked_by: string | null
  created_at: string
}

// What a screen gets. Members: { blocked: true } only.
export interface BlockInfo {
  blocked: true
  reason?: BlockReason
  note?: string | null
  blocked_on?: string
  blocked_by?: string | null
}

export function blockInfo(block: CreatorBlock, isAdmin: boolean): BlockInfo {
  if (!isAdmin) {return { blocked: true }}
  return { blocked: true, reason: block.reason, note: block.note, blocked_on: block.blocked_on, blocked_by: block.blocked_by }
}

export function blockReasonText(info: Pick<BlockInfo, 'reason' | 'note'>): string | null {
  if (!info.reason) {return null}
  const label = BLOCK_REASON_LABELS[info.reason] ?? info.reason
  const note = info.note?.trim()
  return note ? `${label}: ${note}` : label
}

// Lead actions refused for a blocked creator. Replies, opt-outs, bounces and
// the rest still log: they record what the creator did.
export const BLOCKED_ACTIONS: readonly string[] = ['contacted', 'followed_up']

// Approvals an agent may not add (and an admin may not approve) for a blocked
// creator. Opt-outs, status changes (bounces, replies) and questions still go
// through.
export const BLOCKED_APPROVAL_TYPES: readonly string[] = ['reply', 'database_update', 'partner_link']

export function isBlockedAction(action: string): boolean {
  return BLOCKED_ACTIONS.includes(action)
}

export function blockedActionMessage(): string {
  return 'This creator is blocked from campaigns. Ask an admin to unblock them first.'
}

// Input for a new block. Returns the clean values or one message per field.
export interface BlockInput { reason: BlockReason; note: string | null; blocked_on: string }
export function validateBlock(input: unknown, today: string): { values: BlockInput | null; errors: Record<string, string> } {
  const errors: Record<string, string> = {}
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const reason = typeof o.reason === 'string' && (BLOCK_REASONS as readonly string[]).includes(o.reason) ? (o.reason as BlockReason) : null
  if (!reason) {errors.reason = 'Pick a reason.'}
  const noteRaw = typeof o.note === 'string' ? o.note.trim() : ''
  if (noteRaw.length > BLOCK_NOTE_MAX) {errors.note = `Keep the note under ${BLOCK_NOTE_MAX} characters.`}
  if (reason === 'other' && !noteRaw) {errors.note = 'Add a note for the reason "Other".'}
  const date = typeof o.blocked_on === 'string' ? o.blocked_on.trim() : ''
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) {errors.blocked_on = 'Pick the date.'}
  else if (date > today) {errors.blocked_on = 'The date is in the future. Use today or an earlier day.'}
  if (Object.keys(errors).length > 0) {return { values: null, errors }}
  return { values: { reason: reason as BlockReason, note: noteRaw || null, blocked_on: date }, errors }
}

// Creator lead ids an approval would act on, for the block check: every
// creator on a shortlist, the creators a partner link would link, and the
// creator a reply or a Database update is about. Other types: none.
export function approvalCreatorIds(item: {
  type: string; lead_type?: string | null; lead_id?: string | null; payload?: Record<string, unknown> | null
}): string[] {
  const p = item.payload ?? {}
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
  const own = item.lead_type === 'creator' && item.lead_id ? [item.lead_id] : []
  if (item.type === 'shortlist') {return [...new Set(list(p.creator_lead_ids))]}
  if (item.type === 'partner_link') {return [...new Set([...own, ...list(p.lead_ids)])]}
  if (BLOCKED_APPROVAL_TYPES.includes(item.type)) {return own}
  return []
}

export function blockedApprovalMessage(type: string, ids: string[]): string {
  const who = ids.join(', ')
  return type === 'shortlist'
    ? `Blocked from campaigns: ${who}. Edit the shortlist to leave them out.`
    : `Blocked from campaigns: ${who}. Reject this item, or ask an admin to unblock first.`
}
