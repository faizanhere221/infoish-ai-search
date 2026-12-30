import { NextRequest, NextResponse } from 'next/server'
import { createServerSupabase } from '@/lib/db'
import { countryCode } from '@/lib/outreach/database'
import {
  ASSIGN_SETTING_KEYS, emailDomain, isInterested, karachiToday, listsFor, staleCutoff, STALE_STATUSES, ytDueCutoff,
  type AssignDefaults, type LeadType,
} from '@/lib/outreach/rules'
import type { ContactedInfo, DuplicateMatch, OutreachLead, OutreachTeamMember } from '@/lib/outreach/types'

type Supabase = ReturnType<typeof createServerSupabase>

// ─── Caller / permissions ────────────────────────────────────────────────────
// middleware.ts only lets admin, super_admin and outreach tokens reach
// /api/admin/outreach/*. Inside the section:
//   outreach      view + edit + act on the leads THEY OWN (leadAccess() /
//                 scopeToCaller() below), add leads (owned by them), import
//   admin         every lead, + assign, delete/restore, bulk changes,
//                 mailboxes, targets, DNC, erase
//   super_admin   + add / remove team members, change their role
//   agent         an agent key (src/lib/agent-access.ts). Middleware already
//                 limited it to the routes its scopes name. Inside them it
//                 READS every lead / partner (it matches replies on anyone's
//                 leads), is never an admin, and writes only what its
//                 scopes allow (approvals, runs, learnings in Phase 1).

export interface OutreachCaller {
  userId: string
  role: string
  isAdmin: boolean
  isSuperAdmin: boolean
  isAgent: boolean
  agentName: string | null
  agentKeyId: string | null
}

export function getOutreachCaller(request: NextRequest): OutreachCaller | null {
  const userId = request.headers.get('x-user-id')
  const role = request.headers.get('x-user-role') ?? ''
  if (!userId || !['admin', 'super_admin', 'outreach', 'agent'].includes(role)) {return null}
  const isAgent = role === 'agent'
  return {
    userId,
    role,
    isAdmin: role === 'admin' || role === 'super_admin',
    isSuperAdmin: role === 'super_admin',
    isAgent,
    agentName: isAgent ? request.headers.get('x-agent-name') : null,
    agentKeyId: isAgent ? request.headers.get('x-agent-key-id') : null,
  }
}

// Agent-only routes (approvals POST, runs, learnings).
export const agentOnly = () => NextResponse.json({ error: 'Agent key required' }, { status: 403 })

export const unauthorized = () => NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
export const adminOnly = () => NextResponse.json({ error: 'Admin access required' }, { status: 403 })
export const superAdminOnly = () => NextResponse.json({ error: 'Super admin only' }, { status: 403 })
export const leadNotFound = () => NextResponse.json({ error: 'Lead not found' }, { status: 404 })

export function leadTable(leadType: LeadType): 'outreach_creators' | 'outreach_brands' {
  return leadType === 'creator' ? 'outreach_creators' : 'outreach_brands'
}

export function parseLeadType(v: string | null): LeadType | null {
  return v === 'creator' || v === 'brand' ? v : null
}

// URL segment (/leads/creators, /leads/brands) → lead type
export function leadTypeFromSegment(segment: string): LeadType | null {
  if (segment === 'creators') {return 'creator'}
  if (segment === 'brands') {return 'brand'}
  return null
}

export function leadTypeFromId(leadId: string): LeadType | null {
  if (/^C-\d+$/.test(leadId)) {return 'creator'}
  if (/^B-\d+$/.test(leadId)) {return 'brand'}
  return null
}

// ─── Lead access ─────────────────────────────────────────────────────────────
// Admins reach every lead. An outreach member reaches only leads they own;
// anyone else's lead (or an unassigned one) answers 404, the same as a lead
// that doesn't exist, so ids of other people's leads reveal nothing.
export async function leadAccess(
  supabase: Supabase,
  caller: OutreachCaller,
  leadType: LeadType,
  leadId: string,
): Promise<boolean> {
  // Agents read every lead; their scopes give them no lead write route.
  if (caller.isAdmin || caller.isAgent) {return true}
  const { data, error } = await supabase.from(leadTable(leadType)).select('owner_user_id').eq('lead_id', leadId).maybeSingle()
  if (error) {throw error}
  return !!data && data.owner_user_id === caller.userId
}

// Lists, counts and exports: a member only ever sees their own leads,
// whatever owner filter they send.
export function scopeToCaller<T extends { owner?: unknown }>(filters: T, caller: OutreachCaller): T {
  if (!caller.isAdmin && !caller.isAgent) {(filters as { owner?: unknown }).owner = caller.userId}
  return filters
}

// ─── Assignment ──────────────────────────────────────────────────────────────

const ASSIGN_CHUNK = 1000 // outreach_assign_leads() max per call

// Changes the owner (null = unassign) through outreach_assign_leads(): one
// owner_changed activity row per lead that actually changed. Needs
// features.assignment. Throws the RPC error (map it with mapDbError).
export async function assignLeads(
  supabase: Supabase,
  leadType: LeadType,
  leadIds: string[],
  owner: string | null,
  actorId: string,
  rule: 'interested' | 'member_removed' | null = null,
): Promise<{ updated: number; leadIds: string[] }> {
  const changed: string[] = []
  for (let i = 0; i < leadIds.length; i += ASSIGN_CHUNK) {
    const { data, error } = await supabase.rpc('outreach_assign_leads', {
      p_lead_type: leadType,
      p_lead_ids: leadIds.slice(i, i + ASSIGN_CHUNK),
      p_owner: owner,
      p_user_id: actorId,
      p_rule: rule,
    })
    if (error) {throw error}
    changed.push(...(((data ?? {}) as { lead_ids?: string[] }).lead_ids ?? []))
  }
  return { updated: changed.length, leadIds: changed }
}

// Default owner rules (Team page). null for a rule nobody picked, and for
// every rule before the migration.
export async function loadAssignDefaults(supabase: Supabase): Promise<AssignDefaults> {
  const out: AssignDefaults = { priority: null, creator: null, brand: null, interested: null, big_creator: null }
  const { data, error } = await supabase.from('outreach_settings').select('key, value').in('key', Object.values(ASSIGN_SETTING_KEYS))
  if (error) {return out}
  for (const [rule, key] of Object.entries(ASSIGN_SETTING_KEYS) as [keyof AssignDefaults, string][]) {
    const v = (data ?? []).find((r) => r.key === key)?.value
    out[rule] = typeof v === 'string' && v ? v : null
  }
  return out
}

// "Anything set to Interested goes to <person>": after a status change,
// hands the leads to the Interested owner (when one is set and they aren't
// theirs already). Returns the new owner id, or null when nothing moved.
export async function applyInterestedRule(
  supabase: Supabase,
  leadType: LeadType,
  leadIds: string[],
  status: string | null | undefined,
  actorId: string,
): Promise<string | null> {
  if (!isInterested(leadType, status) || leadIds.length === 0) {return null}
  const owner = (await loadAssignDefaults(supabase)).interested
  if (!owner) {return null}
  const { updated } = await assignLeads(supabase, leadType, leadIds, owner, actorId, 'interested')
  return updated > 0 ? owner : null
}

// ─── RPC / trigger errors ────────────────────────────────────────────────────
// The SQL functions raise short codes as the error message (see the
// migration). Map them to user-facing text here, in one place.

const RPC_ERRORS: Record<string, [number, string]> = {
  outreach_bad_action: [400, 'This action does not apply to this lead.'],
  outreach_not_found: [404, 'Lead not found.'],
  outreach_vetting_not_in_db: [409, 'Add this creator to the Creator Database first.'],
  outreach_already_blocked: [409, 'This creator is already blocked from campaigns.'],
  outreach_not_blocked: [409, 'This creator is not blocked.'],
  outreach_block_bad_date: [400, 'The block date is in the future. Use today or an earlier day.'],
  outreach_signal_bad_kind: [400, 'Pick a signal type. Sponsors creators comes from a sighting.'],
  outreach_signal_bad_date: [400, 'Check the dates: the day you read the page is not in the future, and an announcement is not after it.'],
  outreach_signal_not_client: [400, 'A competitor signal needs a brand we work with (Client Database stage active or past, or status won).'],
  outreach_signal_not_found: [404, 'Signal or sighting not found.'],
  outreach_signal_from_sighting: [409, 'This signal comes from a sighting. Remove the sighting instead.'],
  outreach_sighting_no_creator: [404, 'Creator lead not found (or deleted). Add the creator first.'],
  outreach_sighting_no_domain: [400, "Add the brand's website domain (example.com)."],
  outreach_brief_not_found: [404, 'Brief not found.'],
  outreach_brief_closed: [409, 'This brief is closed. Record a new brief for the brand.'],
  outreach_brief_changed: [409, 'Someone changed this brief since you opened it. Reload it and check again.'],
  outreach_brief_not_qualified: [409, 'The brief is not qualified yet: it needs a budget, a market, a niche and a timeline.'],
  outreach_brief_stale: [409, 'The brief was confirmed more than 5 working days ago. Confirm it with the brand, then click "Reconfirmed".'],
  outreach_shortlists_full: [409, '3 shortlists are active. Close one first (or a super admin overrides).'],
  outreach_shortlist_empty: [400, 'No creators on the shortlist.'],
  outreach_send_not_found: [404, 'Email not found'],
  outreach_send_bad_claim: [409, 'This claim is not the current one for the email.'],
  outreach_send_not_claimed: [409, 'The email is not claimed (it was sent, cancelled or expired).'],
  outreach_fit_daily_cap: [429, 'The homepage fit check reached its 40 pages for today.'],
  outreach_sighting_brand_cap: [429, 'Daily limit reached: this key has added 20 new brands through sightings today (Karachi day). Sightings of brands already in the CRM still go in; new brands wait until tomorrow.'],
  outreach_block_note_required: [400, 'Add a note for the reason "Other".'],
  outreach_vetting_bad_date: [400, 'The date of the numbers is in the future. Use today or an earlier day.'],
  outreach_dnc: [409, 'This lead is on the do-not-contact list.'],
  outreach_not_contacted: [409, 'Mark the lead as contacted before you log a follow-up.'],
  outreach_mailbox_required: [400, 'Pick a mailbox for email outreach.'],
  outreach_mailbox_inactive: [409, 'This mailbox is paused or no longer exists.'],
  outreach_mailbox_full: [409, 'This mailbox reached its daily limit. Use another mailbox or wait until tomorrow.'],
  outreach_undo_not_yours: [403, 'Only the person who logged an action undoes it.'],
  outreach_undo_done: [409, 'This action is already undone.'],
  outreach_undo_expired: [409, 'Undo is available for 10 minutes after an action.'],
  outreach_undo_not_latest: [409, 'A newer action exists on this lead. Only the latest action is undone.'],
  outreach_undo_unsupported: [409, 'This action has no undo.'],
  outreach_import_too_large: [400, 'Import up to 5,000 rows at a time.'],
  outreach_bad_field: [400, 'This field is not editable.'],
  outreach_deleted: [409, 'This lead was deleted. An admin restores it from the Deleted filter first.'],
  outreach_too_many: [400, 'Send up to 1,000 leads at a time.'],
  outreach_db_not_found: [404, 'This lead is not in the Database.'],
  outreach_contact_required: [409, 'Pick which contact this was. Every contact of this brand is past this step.'],
  outreach_contact_not_found: [404, 'Contact not found. Reload the page.'],
  outreach_db_item_not_found: [404, 'This row no longer exists. Reload the page.'],
  outreach_bad_owner: [400, 'Pick an active team member.'],
  outreach_claim_too_many: [400, 'Claim 1 to 25 leads at a time.'],
  outreach_claim_cap: [409, "You reached today's claim limit. Ask an admin for more leads or claim again tomorrow."],
  // outreach_discovery_migration.sql (schema 30): Cuto's candidates and the Check queue.
  outreach_discovery_cap: [429, "Daily limit reached: this key has added 50 candidates of this kind today (Karachi day). The rest wait until tomorrow."],
  outreach_discovery_taken: [409, 'Someone else is checking this candidate. Pick another one.'],
  outreach_discovery_closed: [409, 'This candidate was already checked. Reload the queue.'],
  outreach_discovery_not_claimed: [409, 'Your 30 minutes on this candidate ran out. Open it again to check it.'],
  outreach_blocked: [409, 'This creator is blocked from campaigns.'],
  // outreach_retention_v2_migration.sql: a key the retention job removed
  // (kept as a hash for 12 months) is added again.
  outreach_previously_removed: [409, 'Previously contacted and removed from the CRM. This email, URL or domain is not added again.'],
}

export interface MappedDbError {
  status: number
  message: string
  code: string | null
  detail: string | null
}

export function mapDbError(error: { message?: string; code?: string; details?: string } | null): MappedDbError | null {
  if (!error) {return null}
  const known = error.message ? RPC_ERRORS[error.message] : undefined
  if (known) {
    return { status: known[0], message: known[1], code: error.message ?? null, detail: error.details ?? null }
  }
  // A CHECK constraint: the API validates first, so this is a value the
  // validators missed. Still the caller's input, not a server fault.
  if (error.code === '23514') {
    return { status: 400, message: 'A value is out of range. Check the fields and try again.', code: 'outreach_check', detail: null }
  }
  // Statement timeout: the call ran too long and Postgres cancelled it,
  // so nothing in it was saved. Imports send 200-row batches to avoid it.
  if (error.code === '57014') {
    return { status: 503, message: 'The database took too long on this batch (statement timeout), so nothing in it was saved. Try again with fewer rows.', code: 'outreach_timeout', detail: null }
  }
  if (error.code === '23505' || error.message === 'outreach_duplicate') {
    return { status: 409, message: 'A lead with this email, URL or domain already exists.', code: 'outreach_duplicate', detail: error.details ?? null }
  }
  return null
}

// ─── Team ────────────────────────────────────────────────────────────────────

export async function loadTeam(supabase: Supabase): Promise<OutreachTeamMember[]> {
  const { data: team, error } = await supabase
    .from('outreach_team')
    .select('user_id, display_name, works_saturday, creators_monthly_target, brands_monthly_target, dm_daily_warning, is_active')
    .order('display_name')
  if (error) {throw error}
  const ids = (team ?? []).map((t) => t.user_id as string)
  if (ids.length === 0) {return []}
  const { data: users, error: usersError } = await supabase.from('users').select('id, email, role').in('id', ids)
  if (usersError) {throw usersError}
  const byId = new Map((users ?? []).map((u) => [u.id as string, u]))
  return (team ?? []).map((t) => ({
    ...(t as Omit<OutreachTeamMember, 'email' | 'role'>),
    email: (byId.get(t.user_id)?.email as string) ?? '',
    role: (byId.get(t.user_id)?.role as string) ?? '',
  }))
}

export function teamNameMap(team: OutreachTeamMember[]): Map<string, string> {
  return new Map(team.map((t) => [t.user_id, t.display_name]))
}

// ─── Duplicates / DNC ────────────────────────────────────────────────────────

export interface KeyMatches {
  // "type:value" → existing lead holding that key
  duplicates: Map<string, DuplicateMatch>
  // "type:value" of every DNC entry hit
  dnc: Set<string>
}

// One SQL call (outreach_match_keys) for any number of keys.
export async function matchKeys(supabase: Supabase, keys: { type: string; value: string }[]): Promise<KeyMatches> {
  const result: KeyMatches = { duplicates: new Map(), dnc: new Set() }
  const values = [...new Set(keys.map((k) => k.value))]
  if (values.length === 0) {return result}

  const { data, error } = await supabase.rpc('outreach_match_keys', { p_values: values })
  if (error) {throw error}
  const payload = (data ?? {}) as {
    leads?: { key_type: string; key_value: string; lead_type: LeadType; lead_id: string; owner_user_id: string | null; status: string | null; deleted?: boolean; contact_removed?: boolean; contact_id?: string | null }[]
    dnc?: { key_type: string; key_value: string }[]
    // Keys the retention job removed, kept as hashes (outreach_retention_v2_migration.sql)
    removed?: { key_type: string; key_value: string; lead_type: LeadType }[]
  }

  const wanted = new Set(keys.map((k) => `${k.type}:${k.value}`))
  const leads = (payload.leads ?? []).filter((h) => wanted.has(`${h.key_type}:${h.key_value}`))
  const names = leads.length > 0 ? teamNameMap(await loadTeam(supabase)) : new Map<string, string>()
  for (const h of leads) {
    result.duplicates.set(`${h.key_type}:${h.key_value}`, {
      key_type: h.key_type,
      key_value: h.key_value,
      lead_type: h.lead_type,
      lead_id: h.lead_id,
      owner_name: h.owner_user_id ? names.get(h.owner_user_id) ?? null : null,
      status: h.status,
      deleted: h.deleted === true,
      contact_removed: h.contact_removed === true,
      contact_id: h.contact_id ?? null,
    })
  }
  for (const h of payload.removed ?? []) {
    const key = `${h.key_type}:${h.key_value}`
    if (!wanted.has(key) || result.duplicates.has(key)) {continue}
    result.duplicates.set(key, {
      key_type: h.key_type, key_value: h.key_value, lead_type: h.lead_type, lead_id: '',
      owner_name: null, status: null, deleted: false, removed: true,
    })
  }
  for (const d of payload.dnc ?? []) {
    if (wanted.has(`${d.key_type}:${d.key_value}`)) {result.dnc.add(`${d.key_type}:${d.key_value}`)}
  }
  return result
}

export async function findDuplicates(supabase: Supabase, keys: { type: string; value: string }[]): Promise<Map<string, DuplicateMatch>> {
  return (await matchKeys(supabase, keys)).duplicates
}

export async function findDncHits(supabase: Supabase, keys: { type: string; value: string }[]): Promise<Set<string>> {
  return (await matchKeys(supabase, keys)).dnc
}

// The DNC keys of a stored lead: its normalised columns plus its email domain.
export function storedLeadDncKeys(lead: Partial<OutreachLead>): { type: string; value: string }[] {
  const keys: { type: string; value: string }[] = []
  const l = lead as Record<string, unknown>
  if (typeof l.email_norm === 'string') {
    keys.push({ type: 'email', value: l.email_norm })
    const d = emailDomain(l.email_norm)
    if (d) {keys.push({ type: 'domain', value: d })}
  }
  if (typeof l.profile_url_norm === 'string') {keys.push({ type: 'profile_url', value: l.profile_url_norm })}
  if (typeof l.domain_norm === 'string') {keys.push({ type: 'domain', value: l.domain_norm })}
  return keys
}

// Adds `dnc: true|false` to each lead of a page.
export async function withDncFlags<T extends Partial<OutreachLead>>(supabase: Supabase, leads: T[]): Promise<(T & { dnc: boolean })[]> {
  const keysByLead = leads.map((l) => storedLeadDncKeys(l))
  const hits = await findDncHits(supabase, keysByLead.flat())
  return leads.map((l, i) => ({ ...l, dnc: keysByLead[i].some((k) => hits.has(`${k.type}:${k.value}`)) }))
}

// ─── Lead list filters (tables + CSV export) ─────────────────────────────────

export interface LeadFilters {
  owner: string | null // user id, 'none', or null for everyone
  status: string[]
  country: string | null
  niche: string | null
  platform: string | null
  channel: string | null
  mailbox: string | null // the mailbox of the lead's latest send (brands: of any contact's latest send)
  missingEmail: boolean
  deleted: boolean // true: only deleted leads (admin "Deleted" filter); false: deleted leads hidden
  stale: boolean // open status, no activity for STALE_AFTER_DAYS (assignment migration; routes clear it before then)
  ytDue: boolean // YouTube API data not cleared and reaching 28 days within 2 days (ytDueCutoff)
  ytFailing: boolean // YouTube refresh failing: no good refresh for 25+ days (schema 17; routes clear it before then)
  ytFailingBefore: string | null // set by the route (applyRetentionFilters): the 25-day cutoff, null = nothing failing yet
  ytFailingExclude?: string[] // set by the route: brands with nothing to look up (ytNothingToLookUpBrandIds), never "failing"
  retentionDue: boolean // reaching 24 months without contact within 30 days (schema 17)
  onlyIds: string[] | null // set by the route for retentionDue (outreach_retention_due_soon ids)
  list: string | null // needs the contacts/lists migration; routes clear it before then
  q: string | null
  sort: string
  dir: 'asc' | 'desc'
}

const SORTABLE: Record<LeadType, string[]> = {
  creator: ['due', 'lead_id', 'name', 'platform', 'country', 'niche', 'subscribers', 'status', 'date_contacted', 'follow_up_date', 'created_at', 'updated_at'],
  brand: ['due', 'lead_id', 'company', 'country', 'score', 'team_size', 'status', 'date_contacted', 'follow_up_date', 'created_at', 'updated_at'],
}

const SEARCH_COLUMNS: Record<LeadType, string[]> = {
  creator: ['lead_id', 'name', 'email', 'profile_url', 'sponsor_brands', 'notes', 'extra_text'],
  brand: ['lead_id', 'company', 'domain', 'email', 'contact_name', 'product', 'why_them', 'notes', 'extra_text'],
}

export function parseLeadFilters(leadType: LeadType, params: URLSearchParams, callerId: string): LeadFilters {
  const owner = params.get('owner')
  const sort = params.get('sort') ?? 'created_at'
  return {
    owner: owner === 'me' ? callerId : owner || null,
    status: (params.get('status') ?? '').split(',').filter(Boolean),
    country: params.get('country') || null,
    niche: leadType === 'creator' ? params.get('niche') || null : null,
    platform: leadType === 'creator' ? params.get('platform') || null : null,
    channel: params.get('channel') || null,
    mailbox: params.get('mailbox') || null,
    missingEmail: params.get('missing') === 'email',
    deleted: params.get('deleted') === '1',
    stale: params.get('stale') === '1',
    ytDue: params.get('yt_due') === '1',
    ytFailing: params.get('yt_failing') === '1',
    ytFailingBefore: null,
    retentionDue: params.get('retention_due') === '1',
    onlyIds: null,
    list: (listsFor(leadType) as readonly string[]).includes(params.get('list') ?? '') ? params.get('list') : null,
    // PostgREST's or() syntax treats , ( ) as separators; strip them and the
    // ilike wildcards so a search term can't change the filter itself.
    q: (params.get('q') ?? '').replace(/[,()%*\\"]/g, ' ').trim().slice(0, 100) || null,
    sort: SORTABLE[leadType].includes(sort) ? sort : 'created_at',
    dir: params.get('dir') === 'asc' ? 'asc' : 'desc',
  }
}

// A PostgREST "in" list literal for `.not(col, 'in', <this>)`, each value
// quoted.
export function postgrestList(values: string[]): string {
  return `(${values.map((v) => `"${v.replace(/["\\]/g, '')}"`).join(',')})`
}

export function leadListQuery(
  supabase: Supabase,
  leadType: LeadType,
  f: LeadFilters,
  // true: rows + count, 'head': count only, 'ids': lead ids only
  mode: boolean | 'head' | 'ids',
) {
  // Always the table: no view of metrics calculated from YouTube API data.
  const source = leadTable(leadType)
  let query = supabase.from(source).select(
    mode === 'head' || mode === 'ids' ? 'lead_id' : '*',
    mode === true || mode === 'head' ? { count: 'exact', head: mode === 'head' } : undefined,
  )
  if (f.owner === 'none') {query = query.is('owner_user_id', null)}
  else if (f.owner) {query = query.eq('owner_user_id', f.owner)}
  if (f.status.length > 0) {query = query.in('status', f.status)}
  // Countries are stored as codes: "United States" or "us" filters on "US";
  // other text ("Unknown (searched USA)") matches as written.
  if (f.country) {
    const code = countryCode(f.country)
    query = code ? query.eq('country', code) : query.ilike('country', f.country)
  }
  if (f.niche) {query = query.ilike('niche', f.niche)}
  if (f.platform) {query = query.ilike('platform', f.platform)}
  if (f.channel) {query = query.eq('channel', f.channel)}
  if (f.mailbox) {query = query.eq('mailbox_id', f.mailbox)}
  if (f.missingEmail) {query = query.is('email', null)}
  if (f.list) {query = query.eq('list', f.list)}
  query = f.deleted ? query.not('deleted_at', 'is', null) : query.is('deleted_at', null)
  if (f.stale) {query = query.in('status', [...STALE_STATUSES]).lt('last_activity_at', staleCutoff().toISOString())}
  if (f.ytDue) {query = query.is('yt_cleared_at', null).lte('yt_fetched_at', ytDueCutoff().toISOString())}
  if (f.ytFailing) {
    query = f.ytFailingBefore ? query.lt('yt_refreshed_at', f.ytFailingBefore) : query.in('lead_id', ['__none__'])
    if (f.ytFailingBefore && f.ytFailingExclude?.length) {query = query.not('lead_id', 'in', postgrestList(f.ytFailingExclude))}
  }
  if (f.onlyIds) {query = query.in('lead_id', f.onlyIds.length ? f.onlyIds : ['__none__'])}
  if (f.q) {
    const term = f.q
    query = query.or(SEARCH_COLUMNS[leadType].map((c) => `${c}.ilike.%${term}%`).join(','))
  }
  // 'due': follow-ups due today or overdue first (earliest first), then the
  // ones scheduled later, then leads with no follow-up, newest first.
  if (f.sort === 'due') {
    return query
      .order('follow_up_date', { ascending: true, nullsFirst: false })
      .order('created_at', { ascending: false })
      .order('lead_id', { ascending: true })
  }
  return query
    .order(f.sort, { ascending: f.dir === 'asc', nullsFirst: false })
    .order('lead_id', { ascending: true })
}

// ─── Follow-ups: the latest "contacted" activity per lead / contact ─────────

const CONTACTED_CHUNK = 200

// Keys: contactedKey(leadId) for the lead itself (creators, brands without
// contacts) and contactedKey(leadId, contactId) per brand contact. Reads
// activity rows that already exist, so leads contacted before this feature
// show too. Columns follow the schema: contact_id after the contacts
// migration, subject after outreach_followups_migration.sql.
export function contactedKey(leadId: string, contactId?: string | null): string {
  return `${leadId}|${contactId ?? ''}`
}

export async function loadContactedInfo(
  supabase: Supabase,
  leadIds: string[],
  features: { contacts: boolean; followUps: boolean },
): Promise<Map<string, ContactedInfo>> {
  const out = new Map<string, ContactedInfo>()
  const ids = [...new Set(leadIds)]
  const columns = `lead_id, user_id, mailbox_id, channel, created_at${features.contacts ? ', contact_id' : ''}${features.followUps ? ', subject' : ''}`
  for (let i = 0; i < ids.length; i += CONTACTED_CHUNK) {
    const chunk = ids.slice(i, i + CONTACTED_CHUNK)
    const rows = await fetchAllRows<{
      lead_id: string; contact_id?: string | null; user_id: string | null; mailbox_id: string | null
      channel: string | null; created_at: string; subject?: string | null
    }>((from, to) => supabase.from('outreach_activity').select(columns)
      .in('lead_id', chunk).eq('action', 'contacted').is('undone_at', null)
      .order('created_at', { ascending: false }).order('id', { ascending: false })
      .range(from, to), 20_000)
    for (const r of rows) {
      const key = contactedKey(r.lead_id, r.contact_id)
      if (out.has(key)) {continue} // newest first: keep the latest
      out.set(key, {
        at: r.created_at,
        date: karachiToday(new Date(r.created_at)),
        user_id: r.user_id,
        mailbox_id: r.mailbox_id,
        channel: r.channel,
        subject: r.subject ?? null,
      })
    }
  }
  return out
}

export interface FilterValues {
  countries: string[]
  niches: string[]
  platforms: string[]
}

// Distinct values for the filter dropdowns (SQL, so it sees every row).
export async function filterValues(supabase: Supabase, leadType: LeadType): Promise<FilterValues> {
  const { data, error } = await supabase.rpc('outreach_filter_values')
  if (error) {throw error}
  const v = (data ?? {}) as Record<string, string[]>
  return leadType === 'creator'
    ? { countries: v.creator_countries ?? [], niches: v.creator_niches ?? [], platforms: v.creator_platforms ?? [] }
    : { countries: v.brand_countries ?? [], niches: [], platforms: [] }
}

// Pages through a query 1,000 rows at a time (PostgREST's response cap).
export async function fetchAllRows<T>(
  page: (from: number, to: number) => PromiseLike<{ data: unknown[] | null; error: unknown }>,
  max: number,
): Promise<T[]> {
  const rows: T[] = []
  for (let from = 0; from < max; from += 1000) {
    const { data, error } = await page(from, Math.min(from + 999, max - 1))
    if (error) {throw error}
    rows.push(...((data ?? []) as T[]))
    if (!data || data.length < 1000) {break}
  }
  return rows
}
