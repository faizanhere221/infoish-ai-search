import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { NICHES } from '@/utils/constants'
import { countryCode } from '@/lib/outreach/database'
import {
  BACKUP_THRESHOLD, DISCOVERY_CAP_PER_DAY, FEEDBACK_DAYS, discoveryFeedback, SKIP_REASON_LABELS, validateBrandCandidate, validateCreatorCandidate, validateRequest,
  type DiscoveryKind, type FeedbackCandidate, type LeadForOutcome, type RequestValues, type SkipReason,
} from '@/lib/outreach/discovery'
import { karachiToday } from '@/lib/outreach/rules'
import { mapDbError, type OutreachCaller } from '@/lib/outreach/server'
import { outreachFeatures } from '@/lib/outreach/schema'

type Supabase = ReturnType<typeof createServerSupabase>

// Server side of discovery (schema 30). Pure rules: discovery.ts; SQL:
// supabase/outreach_discovery_migration.sql.

export interface SubmitResult {
  kind: DiscoveryKind
  row: number
  ok: boolean
  id?: string
  status?: string
  skip_reason?: string | null
  skip_label?: string | null
  brand_lead_id?: string | null
  signal_id?: string | null
  error?: string
  code?: string | null
  fields?: Record<string, string>
}

/** Candidates this key added today per kind (skipped rows don't count), and what is left. */
export async function discoveryRoom(supabase: Supabase, keyId: string | null): Promise<Record<DiscoveryKind, { used: number; cap: number; left: number }>> {
  const today = karachiToday()
  const out = {} as Record<DiscoveryKind, { used: number; cap: number; left: number }>
  for (const kind of ['creator', 'brand'] as DiscoveryKind[]) {
    let q = supabase.from('discovery_candidates').select('id', { count: 'exact', head: true })
      .eq('kind', kind).eq('submitted_on', today).neq('status', 'skipped')
    q = keyId ? q.eq('agent_key_id', keyId) : q.is('agent_key_id', null)
    const { count, error } = await q
    if (error) {throw error}
    const used = count ?? 0
    out[kind] = { used, cap: DISCOVERY_CAP_PER_DAY[kind], left: Math.max(0, DISCOVERY_CAP_PER_DAY[kind] - used) }
  }
  return out
}

/**
 * Checks and stores Cuto's suggestions, one row at a time (a bad row never
 * stops the others). Agent keys get the daily caps; people have none. A
 * brief or request id must exist (and a request be open).
 */
export async function submitCandidates(
  supabase: Supabase,
  caller: OutreachCaller,
  rows: { kind: DiscoveryKind; input: unknown; row: number }[],
): Promise<SubmitResult[]> {
  const today = karachiToday()
  const results: SubmitResult[] = []
  const parsed = rows.map((r) => ({
    ...r,
    v: r.kind === 'creator' ? validateCreatorCandidate(r.input, NICHES) : validateBrandCandidate(r.input, today),
  }))

  // Briefs and requests named by the creator rows.
  const briefIds = [...new Set(parsed.flatMap((p) => (p.kind === 'creator' && p.v.values && 'brief_id' in p.v.values && p.v.values.brief_id ? [p.v.values.brief_id] : [])))]
  const requestIds = [...new Set(parsed.flatMap((p) => (p.kind === 'creator' && p.v.values && 'request_id' in p.v.values && p.v.values.request_id ? [p.v.values.request_id] : [])))]
  const briefs = new Set<string>()
  const requests = new Map<string, string>()
  if (briefIds.length) {
    const { data, error } = await supabase.from('brand_briefs').select('id').in('id', briefIds)
    if (error) {throw error}
    for (const b of data ?? []) {briefs.add(b.id as string)}
  }
  if (requestIds.length) {
    const { data, error } = await supabase.from('creator_requests').select('id, status').in('id', requestIds)
    if (error) {throw error}
    for (const r of data ?? []) {requests.set(r.id as string, r.status as string)}
  }

  const cap = (kind: DiscoveryKind) => (caller.isAgent ? DISCOVERY_CAP_PER_DAY[kind] : null)
  for (const p of parsed) {
    if (!p.v.values) {
      const bad = Object.keys(p.v.errors)
      results.push({ kind: p.kind, row: p.row, ok: false, error: p.v.errors[bad[0]], fields: p.v.errors })
      continue
    }
    const values = p.v.values as unknown as Record<string, unknown>
    if (p.kind === 'creator') {
      if (values.brief_id && !briefs.has(values.brief_id as string)) {
        results.push({ kind: p.kind, row: p.row, ok: false, error: 'Unknown brief id.', fields: { brief_id: 'Unknown brief id.' } })
        continue
      }
      if (values.request_id && requests.get(values.request_id as string) !== 'open') {
        const msg = requests.has(values.request_id as string) ? 'This creator request is no longer open.' : 'Unknown creator request id.'
        results.push({ kind: p.kind, row: p.row, ok: false, error: msg, fields: { request_id: msg } })
        continue
      }
    }
    const { data, error } = await supabase.rpc('outreach_discovery_submit', {
      p_kind: p.kind, p: values, p_key_id: caller.agentKeyId, p_user_id: caller.userId, p_cap: cap(p.kind),
    })
    if (error) {
      const mapped = mapDbError(error)
      if (!mapped) {captureError(error, { route: 'outreach_discovery_submit', kind: p.kind })}
      results.push({ kind: p.kind, row: p.row, ok: false, error: mapped?.message ?? 'Not saved: try again later.', code: mapped?.code ?? null })
      continue
    }
    const out = data as { id: string; status: string; skip_reason: string | null; brand_lead_id?: string | null; signal_id?: string | null }
    results.push({
      kind: p.kind, row: p.row, ok: true, id: out.id, status: out.status, skip_reason: out.skip_reason,
      skip_label: out.skip_reason ? SKIP_REASON_LABELS[out.skip_reason as SkipReason] ?? out.skip_reason : null,
      brand_lead_id: out.brand_lead_id ?? null, signal_id: out.signal_id ?? null,
    })
  }
  return results
}

// ─── Creator requests ────────────────────────────────────────────────────────

export const REQUEST_COLUMNS = 'id, brand_lead_id, brief_id, platforms, niches, countries, sub_range, face_to_camera, needed, found, status, note, created_by, created_at, updated_at, filled_at, closed_at'

export interface CreatorRequestRow {
  id: string
  brand_lead_id: string
  brief_id: string | null
  platforms: string[]
  niches: string[]
  countries: string[]
  sub_range: string | null
  face_to_camera: boolean | null
  needed: number
  found: number
  status: 'open' | 'filled' | 'closed'
  note: string | null
  created_by: string | null
  created_at: string
  updated_at: string
  filled_at: string | null
  closed_at: string | null
}

/** Countries from names or codes to ISO codes; text that is not one country is refused by validateRequest(). */
export function requestInput(input: Record<string, unknown>): Record<string, unknown> {
  const countries = Array.isArray(input.countries) ? input.countries.map((c) => countryCode(String(c)) ?? String(c)) : input.countries
  return { ...input, countries }
}

export function checkRequest(input: Record<string, unknown>): { values: RequestValues | null; errors: Record<string, string> } {
  return validateRequest(requestInput(input), NICHES)
}

export async function loadRequests(supabase: Supabase, opts: { status?: 'open' | 'all'; brandLeadId?: string | null; limit?: number }): Promise<CreatorRequestRow[]> {
  let q = supabase.from('creator_requests').select(REQUEST_COLUMNS).order('created_at', { ascending: false }).limit(Math.min(opts.limit ?? 100, 200))
  if ((opts.status ?? 'open') === 'open') {q = q.eq('status', 'open')}
  if (opts.brandLeadId) {q = q.eq('brand_lead_id', opts.brandLeadId)}
  const { data, error } = await q
  if (error) {throw error}
  return (data ?? []) as CreatorRequestRow[]
}

// ─── The Check queue ─────────────────────────────────────────────────────────

export const CANDIDATE_COLUMNS =
  'id, kind, status, skip_reason, why_fits, source_url, channel_url, platform, name, niche, brief_id, request_id, email, email_found_on, email_found_url, ' +
  'flags, big_creator, creator_lead_id, claimed_by, claim_expires_at, checked_by, checked_at, check_result, fail_reason, fail_note, company, domain, signal, ' +
  'signal_id, brand_lead_id, agent_key_id, submitted_on, created_at'

export interface CandidateRow {
  id: string
  kind: DiscoveryKind
  status: string
  skip_reason: string | null
  why_fits: string
  source_url: string
  channel_url: string | null
  platform: string | null
  name: string | null
  niche: string | null
  brief_id: string | null
  request_id: string | null
  email: string | null
  email_found_on: string | null
  email_found_url: string | null
  flags: string | null
  big_creator: boolean
  creator_lead_id: string | null
  claimed_by: string | null
  claim_expires_at: string | null
  checked_by: string | null
  checked_at: string | null
  check_result: Record<string, unknown> | null
  fail_reason: string | null
  fail_note: string | null
  company: string | null
  domain: string | null
  signal: Record<string, unknown> | null
  signal_id: string | null
  brand_lead_id: string | null
  agent_key_id: string | null
  submitted_on: string
  created_at: string
}

export const QUEUE_VIEWS = ['pending', 'passed', 'failed', 'skipped', 'brands'] as const
export type QueueView = (typeof QUEUE_VIEWS)[number]

export async function loadQueue(supabase: Supabase, view: QueueView, limit: number, offset: number): Promise<{ items: CandidateRow[]; total: number }> {
  let q = supabase.from('discovery_candidates').select(CANDIDATE_COLUMNS, { count: 'exact' })
  if (view === 'brands') {q = q.eq('kind', 'brand').order('created_at', { ascending: false })}
  else {
    const status = view === 'pending' ? 'pending_check' : view
    q = q.eq('kind', 'creator').eq('status', status).order(view === 'pending' ? 'created_at' : 'updated_at', { ascending: view === 'pending' })
  }
  // The pending queue is small (50 a day at most): read it whole and put request rows first.
  const { data, error, count } = view === 'pending' ? await q.limit(500) : await q.range(offset, offset + limit - 1)
  if (error) {throw error}
  let items = (data ?? []) as unknown as CandidateRow[]
  if (view === 'pending') {
    items = [...items].sort((a, b) => Number(Boolean(b.request_id)) - Number(Boolean(a.request_id)) || a.created_at.localeCompare(b.created_at))
      .slice(offset, offset + limit)
  }
  return { items, total: count ?? items.length }
}

export async function pendingCheckCount(supabase: Supabase): Promise<number> {
  const { count, error } = await supabase.from('discovery_candidates').select('id', { count: 'exact', head: true }).eq('kind', 'creator').eq('status', 'pending_check')
  if (error) {throw error}
  return count ?? 0
}

/** What each queue row was suggested for: the request (with its brand) or the brief's brand. */
export async function queueContext(supabase: Supabase, items: CandidateRow[]) {
  const requestIds = [...new Set(items.map((i) => i.request_id).filter((x): x is string => Boolean(x)))]
  const briefIds = [...new Set(items.map((i) => i.brief_id).filter((x): x is string => Boolean(x)))]
  const requests = new Map<string, CreatorRequestRow>()
  const briefBrand = new Map<string, string>()
  if (requestIds.length) {
    const { data, error } = await supabase.from('creator_requests').select(REQUEST_COLUMNS).in('id', requestIds)
    if (error) {throw error}
    for (const r of (data ?? []) as CreatorRequestRow[]) {requests.set(r.id, r)}
  }
  if (briefIds.length) {
    const { data, error } = await supabase.from('brand_briefs').select('id, lead_id').in('id', briefIds)
    if (error) {throw error}
    for (const b of data ?? []) {briefBrand.set(b.id as string, b.lead_id as string)}
  }
  const brandIds = [...new Set([...[...requests.values()].map((r) => r.brand_lead_id), ...briefBrand.values()])]
  const companies = new Map<string, string | null>()
  if (brandIds.length) {
    const { data, error } = await supabase.from('outreach_brands').select('lead_id, company').in('lead_id', brandIds)
    if (error) {throw error}
    for (const b of data ?? []) {companies.set(b.lead_id as string, (b.company as string | null) ?? null)}
  }
  return items.map((i) => {
    const r = i.request_id ? requests.get(i.request_id) : undefined
    const brandId = r?.brand_lead_id ?? (i.brief_id ? briefBrand.get(i.brief_id) : undefined) ?? null
    return {
      ...i,
      for_brand: brandId ? { lead_id: brandId, company: companies.get(brandId) ?? null } : null,
      request: r ? { id: r.id, needed: r.needed, found: r.found, niches: r.niches, countries: r.countries, platforms: r.platforms, status: r.status } : null,
    }
  })
}


// ─── Cuto's packet (schema 1.6) ──────────────────────────────────────────────

const shiftDay = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)

/**
 * The packet's discovery section: last week's suggestions with their
 * outcome, the open creator requests, the Check queue and today's room for
 * this key. Names and notes are scrubbed by the caller (cuto-briefing.ts).
 */
export async function loadDiscoverySection(supabase: Supabase, keyId: string | null, base: string) {
  const today = karachiToday()
  const [cands, requests, pending, room] = await Promise.all([
    supabase.from('discovery_candidates')
      .select('id, kind, status, skip_reason, fail_reason, niche, channel_url, domain, creator_lead_id, brand_lead_id, submitted_on')
      .gte('submitted_on', shiftDay(today, -(FEEDBACK_DAYS - 1))).order('submitted_on', { ascending: false }).limit(1000),
    loadRequests(supabase, { status: 'open', limit: 50 }),
    pendingCheckCount(supabase),
    discoveryRoom(supabase, keyId),
  ])
  if (cands.error) {throw cands.error}
  const rows = (cands.data ?? []) as FeedbackCandidate[]
  const creatorIds = [...new Set(rows.map((r) => r.creator_lead_id).filter((x): x is string => Boolean(x)))]
  const brandIds = [...new Set(rows.map((r) => r.brand_lead_id).filter((x): x is string => Boolean(x)))]
  const requestBrandIds = [...new Set(requests.map((r) => r.brand_lead_id))]
  const allBrandIds = [...new Set([...brandIds, ...requestBrandIds])]
  const [creators, brands, fits] = await Promise.all([
    creatorIds.length ? supabase.from('outreach_creators').select('lead_id, status, deleted_at').in('lead_id', creatorIds) : Promise.resolve({ data: [], error: null }),
    allBrandIds.length ? supabase.from('outreach_brands').select('lead_id, status, deleted_at, company').in('lead_id', allBrandIds) : Promise.resolve({ data: [], error: null }),
    brandIds.length ? supabase.from('brand_fit_checks').select('lead_id, outcome, decision, created_at').in('lead_id', brandIds).order('created_at', { ascending: false }) : Promise.resolve({ data: [], error: null }),
  ])
  if (creators.error) {throw creators.error}
  if (brands.error) {throw brands.error}
  if (fits.error) {throw fits.error}
  const leads = new Map<string, LeadForOutcome>()
  for (const l of [...(creators.data ?? []), ...(brands.data ?? [])] as { lead_id: string; status: string; deleted_at: string | null }[]) {
    leads.set(l.lead_id, { status: l.status, deleted_at: l.deleted_at })
  }
  const companies = new Map(((brands.data ?? []) as { lead_id: string; company: string | null }[]).map((b) => [b.lead_id, b.company]))
  // The latest fit check per brand; a person's "marked fit" wins over the page read.
  const fit = new Map<string, string>()
  for (const f of (fits.data ?? []) as { lead_id: string; outcome: string; decision: string | null }[]) {
    if (!fit.has(f.lead_id)) {fit.set(f.lead_id, f.decision === 'marked_fit' ? 'fit' : f.outcome)}
  }
  return {
    feedback: discoveryFeedback(rows, leads, fit),
    requests: requests.map((r) => ({
      id: r.id,
      brand_lead_id: r.brand_lead_id,
      company: companies.get(r.brand_lead_id) ?? null,
      brief_id: r.brief_id,
      platforms: r.platforms,
      niches: r.niches,
      countries: r.countries,
      sub_range: r.sub_range,
      face_to_camera: r.face_to_camera,
      needed: r.needed,
      found: r.found,
      remaining: Math.max(0, r.needed - r.found),
      note: r.note,
      created_at: r.created_at,
    })),
    check_queue: { pending, backup_threshold: BACKUP_THRESHOLD, admin_link: `${base}/admin/outreach/discovery` },
    room,
  }
}


/** The daily briefing's discovery line (Agent 7): the Check queue, today's checks and suggestions, open requests. */
export interface BriefingDiscovery {
  pending_checks: number
  passed: number
  failed: number
  suggested: { creator: number; brand: number }
  open_requests: number
  backup_open: boolean
}

export async function briefingDiscovery(supabase: Supabase, date: string, dayStart: string, dayEnd: string): Promise<BriefingDiscovery | undefined> {
  if (!(await outreachFeatures(supabase)).discovery) {return undefined}
  const head = () => supabase.from('discovery_candidates').select('id', { count: 'exact', head: true })
  const [pending, passed, failed, creators, brands, requests] = await Promise.all([
    pendingCheckCount(supabase),
    head().eq('status', 'passed').gte('checked_at', dayStart).lt('checked_at', dayEnd),
    head().eq('status', 'failed').gte('checked_at', dayStart).lt('checked_at', dayEnd),
    head().eq('kind', 'creator').eq('submitted_on', date).neq('status', 'skipped'),
    head().eq('kind', 'brand').eq('submitted_on', date).neq('status', 'skipped'),
    supabase.from('creator_requests').select('id', { count: 'exact', head: true }).eq('status', 'open'),
  ])
  for (const r of [passed, failed, creators, brands, requests]) {if (r.error) {throw r.error}}
  return {
    pending_checks: pending,
    passed: passed.count ?? 0,
    failed: failed.count ?? 0,
    suggested: { creator: creators.count ?? 0, brand: brands.count ?? 0 },
    open_requests: requests.count ?? 0,
    backup_open: pending < BACKUP_THRESHOLD,
  }
}
