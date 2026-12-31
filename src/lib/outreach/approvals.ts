import { z } from 'zod'
import { validateDbFields, validateDbItem } from '@/lib/outreach/database'
import { karachiToday, validateContactFields, validateLeadField, validatePartnerFields, type PartnerLists } from '@/lib/outreach/rules'
import { syncShortlistPayload } from '@/lib/outreach/shortlist'
import { validateVetting } from '@/lib/outreach/vetting'
import { EMAIL_NAME_MAX, cleanEmailName } from '@/lib/outreach/sending'
import { checkSeoPayload, isSeoItem, seoApplies, seoSummary } from '@/lib/seo/approval-rules'

// The approval queue (/admin/outreach/approvals, outreach_agents_migration.sql).
// Agents add items (POST /api/admin/outreach/approvals, scope approvals:write);
// admins decide (PATCH /api/admin/outreach/approvals/[id]). Pure rules
// here, shared by the routes and the page.

export const APPROVAL_TYPES = [
  'reply', 'post', 'dm', 'shortlist', 'question', 'report', 'rule_change',
  'status_change', 'database_update', 'partner_link', 'opt_out',
  // Agent 2 (SEO), supabase/seo_agent_migration.sql; rules in src/lib/seo/approval-rules.ts
  'seo_proposal', 'brief', 'task',
  // A blog draft waiting for review (supabase/seo_blog_migration_migration.sql); approving publishes nothing.
  'blog_draft',
  // Agent 1 (posting, supabase/posting_agent_migration.sql): a LinkedIn post
  // draft; approving posts nothing (a person copies it and marks it posted).
  'post_draft',
  // A brand or creator email in approve-each mode (supabase/outreach_sending_migration.sql):
  // made only by the planner (/api/admin/outreach/sending/plan); approving queues it for the sender.
  'outreach_email',
] as const
export type ApprovalType = (typeof APPROVAL_TYPES)[number]

export const APPROVAL_TYPE_LABELS: Record<ApprovalType, string> = {
  reply: 'Reply draft', post: 'Post', dm: 'DM to send', shortlist: 'Shortlist', question: 'Question',
  report: 'Report', rule_change: 'Rule change', status_change: 'Status change',
  database_update: 'Creator Database', partner_link: 'Partner', opt_out: 'Opt-out',
  seo_proposal: 'SEO change', brief: 'Blog brief', task: 'Task for you', blog_draft: 'Blog draft',
  post_draft: 'Post draft', outreach_email: 'Email to send',
}

// Approving one of these applies the change, as the approving admin,
// through the same SQL functions people use (approvals-apply.ts). Every
// other type is only marked approved in Phase 1 (nothing is sent), except
// the SEO items seoApplies() names (appliesOnApprove()).
export const APPLY_TYPES: readonly ApprovalType[] = ['status_change', 'database_update', 'partner_link', 'opt_out']

// Created only by the SEO routes / research page, never by POST /approvals.
export function isSeoOnlyItem(item: { type: string; payload?: Record<string, unknown> | null }): boolean {
  return isSeoItem(item)
}

/** True when approving this item applies a change (not only marks it approved). */
export function appliesOnApprove(item: { type: ApprovalType; payload?: Record<string, unknown> | null }): boolean {
  return APPLY_TYPES.includes(item.type) || seoApplies(item)
}

// database_update quality_flags: persona = one person offering several
// accounts, or a celebrity / fictional name (playbook: flag before pitching).
// Approving adds each flag to the creator's Database tags.
export const QUALITY_FLAGS = ['persona'] as const

export const APPROVAL_PRIORITIES = ['opt_out', 'urgent', 'normal'] as const
export type ApprovalPriority = (typeof APPROVAL_PRIORITIES)[number]

export const APPROVAL_STATUSES = ['pending', 'approved', 'edited', 'rejected', 'redo'] as const
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number]

export const APPROVAL_DECISIONS = ['approve', 'edit_approve', 'reject', 'redo'] as const
export type ApprovalDecision = (typeof APPROVAL_DECISIONS)[number]

export const DECISION_STATUS: Record<ApprovalDecision, ApprovalStatus> = {
  approve: 'approved', edit_approve: 'edited', reject: 'rejected', redo: 'redo',
}

// Status changes an agent may propose (through outreach_log_action()).
export const AGENT_STATUS_ACTIONS = {
  creator: ['replied', 'not_interested', 'bounced', 'opted_out'],
  brand: ['replied', 'not_interested', 'bounced', 'opted_out'],
} as const

export interface ApprovalRow {
  id: string
  type: ApprovalType
  agent: string
  priority: ApprovalPriority
  lead_type: 'creator' | 'brand' | 'partner' | null
  lead_id: string | null
  contact_id: string | null
  partner_id: string | null
  mailbox_id: string | null
  thread_ref: string | null
  subject: string | null
  draft: string | null
  original_draft: string | null
  attachment: string | null
  note: string | null
  context: ApprovalContext
  payload: Record<string, unknown>
  status: ApprovalStatus
  decided_by: string | null
  decided_at: string | null
  decision_note: string | null
  applied_at: string | null
  apply_result: Record<string, unknown> | null
  apply_error: string | null
  run_id: string | null
  created_at: string
  // Queue caps and expiry (seo_schema_version 10, approval_queue_migration.sql).
  deferred_count?: number
  deferred_at?: string | null
  closed_reason?: 'expired' | 'stale_low_value' | 'superseded' | null
}

// What the reviewer sees next to the draft.
export interface ApprovalContext {
  from?: string | null
  to?: string | null
  mailbox?: string | null
  folder?: string | null
  received_at?: string | null
  message_id?: string | null
  category?: string | null
  confidence?: string | null
  flags?: string[]
  // The thread, oldest first; the reply being answered is last.
  thread?: { from: string | null; date: string | null; text: string }[]
  extracted?: Record<string, unknown>
  lead_name?: string | null
  attachments?: { filename: string; content_type: string; size: number }[]
  redo_of?: string | null
  match_via?: string | null
  // Who wrote, as Agent 5 classified the sender: creator, brand, agency_or_manager, service, unknown.
  sender_kind?: string | null
  // Drafted late: it waited in outreach_pending_drafts while the queue was full.
  late_reply?: boolean
  late_days?: number
  // Emails to send (set by outreach_send_draft(), never by POST /approvals).
  send_id?: string
  kind?: string | null
  mailbox_id?: string | null
  // Agent 1 post drafts (set by /api/admin/posts, never by POST /approvals).
  channel?: string | null
  slot?: string | null
  track?: string | null
  week_of?: string | null
  suggested_at?: string | null
}

const text = (max: number) => z.string().max(max).nullable().optional()

const contextSchema = z.object({
  from: text(500), to: text(500), mailbox: text(255), folder: text(100), received_at: text(50), message_id: text(1000),
  category: text(50), confidence: text(20),
  flags: z.array(z.string().max(100)).max(20).optional(),
  thread: z.array(z.object({ from: z.string().max(500).nullable(), date: z.string().max(50).nullable(), text: z.string().max(20_000) })).max(20).optional(),
  extracted: z.record(z.unknown()).optional(),
  lead_name: text(255),
  attachments: z.array(z.object({ filename: z.string().max(255), content_type: z.string().max(100), size: z.number().int().min(0) })).max(20).optional(),
  redo_of: text(255),
  // How the reply was matched: email, domain, thread (in_reply_to) or thread (subject).
  match_via: text(255),
  sender_kind: text(50),
  // A creator reply drafted after waiting in outreach_pending_drafts past
  // PENDING_DRAFT_LATE_DAYS (src/lib/queue/rules.ts): passes the queue cap.
  late_reply: z.boolean().optional(),
  late_days: z.number().int().min(0).max(3650).optional(),
}).strict()

export const approvalCreateSchema = z.object({
  type: z.enum(APPROVAL_TYPES),
  priority: z.enum(APPROVAL_PRIORITIES).default('normal'),
  lead_type: z.enum(['creator', 'brand', 'partner']).nullable().optional(),
  lead_id: z.string().max(255).nullable().optional(),
  contact_id: z.string().max(255).nullable().optional(),
  partner_id: z.string().max(255).nullable().optional(),
  mailbox_id: z.string().max(255).nullable().optional(),
  thread_ref: text(1000),
  subject: text(1000),
  draft: text(20_000),
  attachment: text(2000),
  note: text(5000),
  context: contextSchema.default({}),
  payload: z.record(z.unknown()).default({}),
  run_id: z.string().max(255).nullable().optional(),
  dedupe_key: z.string().min(1).max(255).nullable().optional(),
})
export type ApprovalCreate = z.infer<typeof approvalCreateSchema>

export const approvalDecisionSchema = z.object({
  decision: z.enum(APPROVAL_DECISIONS),
  draft: z.string().max(20_000).nullable().optional(),
  payload: z.record(z.unknown()).optional(),
  note: z.string().trim().max(2000).nullable().optional(),
})

// ─── Payload rules per type ──────────────────────────────────────────────────
// Checked when an agent adds an item AND again when an admin edits it, so
// an approval never holds a change the SQL functions would refuse for a
// shape reason.

export interface PayloadCheck {
  ok: boolean
  error?: string
  payload?: Record<string, unknown>
}

function isObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

// A brand matched by its domain, from a sender who is not one of its
// contacts yet: the item carries the new contact, added when it is approved
// (approvals-apply.ts) and then used for the status action. Email required.
export const NEW_CONTACT_FIELDS = ['first_name', 'last_name', 'title', 'email', 'linkedin', 'notes', 'source', 'role_tag'] as const

function checkNewContact(raw: unknown): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  if (!isObj(raw)) {return { ok: false, error: 'new_contact: send an object' }}
  const picked = Object.fromEntries(Object.entries(raw).filter(([k]) => (NEW_CONTACT_FIELDS as readonly string[]).includes(k)))
  const { values, errors } = validateContactFields(picked, false)
  const bad = Object.keys(errors)[0]
  if (bad) {return { ok: false, error: `new_contact.${bad}: ${errors[bad]}` }}
  if (typeof values.email !== 'string' || !values.email) {return { ok: false, error: 'new_contact.email: the new contact needs the sender email' }}
  return { ok: true, value: values }
}

// A creator matched by thread (the reply came from an address the CRM does
// not have): add_email goes on the creator when approved. It becomes the main
// email when the lead has none, else an extra email (extra.alt_emails); the
// main email is never overwritten.
function addEmailPart(leadType: string, payload: Record<string, unknown>): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  if (payload.add_email === undefined || payload.add_email === null || payload.add_email === '') {return { ok: true, value: {} }}
  if (leadType !== 'creator') {return { ok: false, error: 'add_email: creators only (brands get a new contact)' }}
  const r = validateLeadField('email', payload.add_email)
  if (!r.ok || typeof r.value !== 'string' || !r.value) {return { ok: false, error: `add_email: ${r.ok ? 'Enter an email' : r.error}` }}
  return { ok: true, value: { add_email: r.value } }
}

// contact_id, or new_contact (brands only, never both).
function brandContactPart(leadType: string, payload: Record<string, unknown>): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  const contactId = typeof payload.contact_id === 'string' && payload.contact_id ? payload.contact_id : null
  if (leadType !== 'brand') {return { ok: true, value: { contact_id: null } }}
  if (payload.new_contact === undefined || payload.new_contact === null || contactId) {return { ok: true, value: { contact_id: contactId } }}
  const nc = checkNewContact(payload.new_contact)
  if (!nc.ok) {return nc}
  return { ok: true, value: { contact_id: null, new_contact: nc.value } }
}

export function checkApprovalPayload(
  item: { type: ApprovalType; lead_type?: string | null; lead_id?: string | null; payload?: Record<string, unknown> | null },
  payload: Record<string, unknown>,
  lists: PartnerLists,
): PayloadCheck {
  const leadType = item.lead_type ?? null
  const leadId = item.lead_id ?? null
  // SEO items: only the Tier 1 new value is editable (item.payload = what the agent sent).
  if (isSeoItem({ type: item.type, payload: item.payload ?? payload })) {
    return item.payload ? checkSeoPayload(item, payload) : { ok: false, error: 'SEO items come from the SEO routes' }
  }
  switch (item.type) {
    case 'status_change': {
      if (leadType !== 'creator' && leadType !== 'brand') {return { ok: false, error: 'A status change needs a creator or brand lead' }}
      if (!leadId) {return { ok: false, error: 'A status change needs a lead' }}
      const allowed: readonly string[] = AGENT_STATUS_ACTIONS[leadType]
      if (typeof payload.action !== 'string' || !allowed.includes(payload.action)) {
        return { ok: false, error: `Pick a status: ${allowed.join(', ')}` }
      }
      const part = brandContactPart(leadType, payload)
      if (!part.ok) {return { ok: false, error: part.error }}
      const add = addEmailPart(leadType, payload)
      if (!add.ok) {return { ok: false, error: add.error }}
      return { ok: true, payload: { action: payload.action, ...part.value, ...add.value } }
    }
    case 'opt_out': {
      // Matched lead: opted_out through the action. Unmatched sender: the
      // email goes straight on the do-not-contact list.
      if (leadId) {
        if (leadType !== 'creator' && leadType !== 'brand') {return { ok: false, error: 'An opt-out needs a creator or brand lead' }}
        const part = brandContactPart(leadType, payload)
        if (!part.ok) {return { ok: false, error: part.error }}
        const add = addEmailPart(leadType, payload)
        if (!add.ok) {return { ok: false, error: add.error }}
        return { ok: true, payload: { action: 'opted_out', ...part.value, ...add.value } }
      }
      const dnc = isObj(payload.dnc) ? payload.dnc : null
      const email = dnc && typeof dnc.value === 'string' ? dnc.value.trim().toLowerCase() : ''
      if (!dnc || dnc.key_type !== 'email' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 255) {
        return { ok: false, error: 'An opt-out without a lead needs the sender email' }
      }
      return { ok: true, payload: { dnc: { key_type: 'email', value: email } } }
    }
    case 'database_update': {
      if (leadType !== 'creator' || !leadId) {return { ok: false, error: 'Creator Database updates need a creator lead' }}
      const fieldsIn = isObj(payload.fields) ? payload.fields : {}
      // quality_rating stays a person's call.
      const { values, errors } = validateDbFields('creator', fieldsIn, { isAdmin: false })
      const firstField = Object.keys(errors)[0]
      if (firstField) {return { ok: false, error: `${firstField}: ${errors[firstField]}` }}
      const ratesIn = Array.isArray(payload.rates) ? payload.rates : []
      if (ratesIn.length > 30) {return { ok: false, error: 'Up to 30 rates at a time' }}
      const rates: Record<string, unknown>[] = []
      for (const [i, r] of ratesIn.entries()) {
        if (!isObj(r)) {return { ok: false, error: `Rate ${i + 1}: send an object` }}
        const v = validateDbItem('rates', r, false)
        const bad = Object.keys(v.errors)[0]
        if (bad) {return { ok: false, error: `Rate ${i + 1} ${bad}: ${v.errors[bad]}` }}
        rates.push(v.values)
      }
      // quality_flags: warnings the agent raises (persona). Saved as tags.
      const flagsIn = payload.quality_flags === undefined || payload.quality_flags === null ? [] : payload.quality_flags
      if (!Array.isArray(flagsIn) || flagsIn.some((f) => !(QUALITY_FLAGS as readonly unknown[]).includes(f))) {
        return { ok: false, error: `quality_flags: only ${QUALITY_FLAGS.join(', ')}` }
      }
      const flags = [...new Set(flagsIn as string[])]
      // vetting: a check read off the creator's analytics (vetting.ts);
      // approving saves it as the approving admin.
      let vetting: Record<string, unknown> | null = null
      if (payload.vetting !== undefined && payload.vetting !== null) {
        const v = validateVetting(payload.vetting, karachiToday())
        const badV = Object.keys(v.errors)[0]
        if (badV) {return { ok: false, error: `vetting.${badV}: ${v.errors[badV]}` }}
        vetting = v.values
      }
      if (Object.keys(values).length === 0 && rates.length === 0 && flags.length === 0 && !vetting) {return { ok: false, error: 'Nothing to save' }}
      return { ok: true, payload: { fields: values, rates, ...(flags.length ? { quality_flags: flags } : {}), ...(vetting ? { vetting } : {}) } }
    }
    case 'shortlist': {
      // Agent 6's shortlist: the creators on it (the route checks each has a
      // green or amber vetting check from the last 90 days).
      const ids = Array.isArray(payload.creator_lead_ids) ? payload.creator_lead_ids : []
      if (ids.length === 0 || ids.length > 50 || ids.some((l) => typeof l !== 'string' || !/^C-\d+$/.test(l))) {
        return { ok: false, error: 'creator_lead_ids: 1 to 50 creator leads (C-0123)' }
      }
      return { ok: true, payload: syncShortlistPayload({ ...payload, creator_lead_ids: [...new Set(ids as string[])] }) }
    }
    case 'partner_link': {
      const leadIds = Array.isArray(payload.lead_ids) ? payload.lead_ids : []
      if (leadIds.length > 50 || leadIds.some((l) => typeof l !== 'string' || !/^C-\d+$/.test(l))) {
        return { ok: false, error: 'lead_ids: creator leads only (C-0123), up to 50' }
      }
      const partnerId = typeof payload.partner_id === 'string' && /^P-\d+$/.test(payload.partner_id) ? payload.partner_id : null
      if (partnerId) {return { ok: true, payload: { partner_id: partnerId, lead_ids: leadIds } }}
      if (!isObj(payload.partner)) {return { ok: false, error: 'Send partner_id or the new partner' }}
      const { owner_user_id: _owner, ...fields } = payload.partner
      void _owner
      const { values, errors } = validatePartnerFields(fields, lists, false)
      const bad = Object.keys(errors)[0]
      if (bad) {return { ok: false, error: `partner.${bad}: ${errors[bad]}` }}
      return { ok: true, payload: { partner: values, lead_ids: leadIds } }
    }
    case 'outreach_email': {
      // Only the email subject and, for a brand email, the company name it
      // uses are editable here (the body is the draft); the rest stays as
      // the planner wrote it.
      const subject = typeof payload.email_subject === 'string' ? payload.email_subject.trim() : ''
      if (!subject || subject.length > 200) {return { ok: false, error: 'The email subject is 1 to 200 characters' }}
      const out: Record<string, unknown> = { ...(item.payload ?? {}), email_subject: subject }
      if (item.payload?.stream === 'brand' && payload.display_name !== undefined && payload.display_name !== item.payload?.display_name) {
        const name = cleanEmailName(payload.display_name)
        if (!name) {return { ok: false, error: `The company name is plain text, 1 to ${EMAIL_NAME_MAX} characters, no links or dashes` }}
        out.display_name = name
        out.display_name_source = 'person'
      }
      return { ok: true, payload: out }
    }
    default:
      return { ok: true, payload }
  }
}

function newContactLabel(p: Record<string, unknown>): string {
  const nc = isObj(p.new_contact) ? p.new_contact : null
  if (!nc) {return ''}
  const name = [nc.first_name, nc.last_name].filter((v) => typeof v === 'string' && v).join(' ')
  return `, adding ${name ? `${name} (${String(nc.email)})` : String(nc.email)} as a contact`
}

function addEmailLabel(p: Record<string, unknown>): string {
  return typeof p.add_email === 'string' && p.add_email ? `, adding ${p.add_email} to the creator` : ''
}

// One line for the list view: what approving it does.
export function approvalSummary(a: Pick<ApprovalRow, 'type' | 'payload' | 'lead_id'>): string {
  const p = a.payload ?? {}
  if (isSeoItem(a)) {return seoSummary(a)}
  switch (a.type) {
    case 'status_change': return `Set ${a.lead_id} to ${String(p.action ?? '?').replace(/_/g, ' ')}${newContactLabel(p)}${addEmailLabel(p)}`
    case 'opt_out': return a.lead_id ? `Opt out ${a.lead_id} (do-not-contact list)${newContactLabel(p)}${addEmailLabel(p)}` : `Add ${String((p.dnc as Record<string, unknown> | undefined)?.value ?? '?')} to the do-not-contact list`
    case 'database_update': {
      const fields = Object.keys((p.fields as Record<string, unknown> | undefined) ?? {})
      const rates = Array.isArray(p.rates) ? p.rates.length : 0
      const flags = Array.isArray(p.quality_flags) ? p.quality_flags.map(String) : []
      const vetting = isObj(p.vetting) ? `vetting check (${String(p.vetting.period ?? '?')}, ${String(p.vetting.checked_at ?? '?')})` : ''
      return `Creator Database for ${a.lead_id}: ${[fields.length ? fields.join(', ') : '', rates ? `${rates} rate${rates === 1 ? '' : 's'}` : '', flags.length ? `flag ${flags.join(', ')}` : '', vetting].filter(Boolean).join(' + ')}`
    }
    case 'partner_link': {
      const name = p.partner_id ? String(p.partner_id) : String((p.partner as Record<string, unknown> | undefined)?.name ?? 'new partner')
      const n = Array.isArray(p.lead_ids) ? p.lead_ids.length : 0
      return `${p.partner_id ? 'Link' : 'Add partner'} ${name}${n ? `, linked to ${n} creator${n === 1 ? '' : 's'}` : ''}`
    }
    case 'shortlist': {
      const n = Array.isArray(p.creator_lead_ids) ? p.creator_lead_ids.length : 0
      return `Shortlist of ${n} creator${n === 1 ? '' : 's'}`
    }
    default: return APPROVAL_TYPE_LABELS[a.type]
  }
}
