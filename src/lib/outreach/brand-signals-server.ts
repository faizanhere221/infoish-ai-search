import { createServerSupabase } from '@/lib/db'
import {
  addedByCuto, brandScore, reasonLine, SIGHTING_NEW_BRANDS_PER_DAY, SIGNAL_LISTS, TOP_DEFAULT, type SightingValues, type SignalReason, type SignalRow, type TopView,
} from '@/lib/outreach/brand-signals'
import { karachiToday, normalizeDomain } from '@/lib/outreach/rules'
import { NEEDS_SIGHTING_CAP_MIGRATION, outreachFeatures } from '@/lib/outreach/schema'
import { loadTeam, mapDbError, teamNameMap, type OutreachCaller } from '@/lib/outreach/server'

type Supabase = ReturnType<typeof createServerSupabase>

// Server side of brand signals (schema 25). Pure rules: brand-signals.ts.

export const SIGNAL_COLUMNS = 'id, lead_id, kind, source_url, seen_on, event_on, evidence, detail, sighting_id, added_via, added_by, created_at, removed_at'
export const SIGHTING_COLUMNS = 'id, brand_lead_id, brand_name, brand_domain, creator_lead_id, content_url, platform, seen_on, evidence_type, evidence_note, verified_via, verified_by, created_at'
const CHUNK = 200

export interface SightingRow {
  id: string
  brand_lead_id: string
  brand_name: string
  brand_domain: string | null
  creator_lead_id: string
  creator_name?: string | null
  content_url: string
  platform: string
  seen_on: string
  evidence_type: string
  evidence_note: string | null
  verified_via: 'person' | 'cuto'
  verified_by: string | null
  created_at: string
}

/** Active signals of these brands, by lead id. */
export async function loadBrandSignals(supabase: Supabase, leadIds: string[]): Promise<Map<string, SignalRow[]>> {
  const out = new Map<string, SignalRow[]>()
  const ids = [...new Set(leadIds)]
  for (let i = 0; i < ids.length; i += CHUNK) {
    const { data, error } = await supabase.from('brand_signals').select(SIGNAL_COLUMNS)
      .is('removed_at', null).in('lead_id', ids.slice(i, i + CHUNK)).order('seen_on', { ascending: false })
    if (error) {throw error}
    for (const r of (data ?? []) as SignalRow[]) {out.set(r.lead_id, [...(out.get(r.lead_id) ?? []), r])}
  }
  return out
}

/** Everything the lead panel shows: signals, sightings (with the creator's name), score and reasons. */
export async function loadBrandEvidence(supabase: Supabase, leadId: string) {
  const [signals, sightings, lead] = await Promise.all([
    supabase.from('brand_signals').select(SIGNAL_COLUMNS).eq('lead_id', leadId).is('removed_at', null).order('seen_on', { ascending: false }),
    supabase.from('brand_sightings').select(SIGHTING_COLUMNS).eq('brand_lead_id', leadId).is('removed_at', null).order('seen_on', { ascending: false }).limit(200),
    supabase.from('outreach_brands').select('source').eq('lead_id', leadId).maybeSingle(),
  ])
  if (signals.error) {throw signals.error}
  if (sightings.error) {throw sightings.error}
  if (lead.error) {throw lead.error}
  const rows = (sightings.data ?? []) as SightingRow[]
  const creatorIds = [...new Set(rows.map((r) => r.creator_lead_id))]
  const names = new Map<string, string | null>()
  if (creatorIds.length > 0) {
    const { data, error } = await supabase.from('outreach_creators').select('lead_id, name').in('lead_id', creatorIds)
    if (error) {throw error}
    for (const c of data ?? []) {names.set(c.lead_id as string, (c.name as string | null) ?? null)}
  }
  const list = (signals.data ?? []) as SignalRow[]
  const { score, reasons } = brandScore(list, karachiToday())
  return {
    signals: list, sightings: rows.map((r) => ({ ...r, creator_name: names.get(r.creator_lead_id) ?? null })), score, reasons,
    added_by_cuto: addedByCuto(lead.data?.source),
  }
}

export interface TopBrand {
  lead_id: string
  company: string | null
  domain: string | null
  list: string | null
  country: string | null
  owner_user_id: string | null
  owner_name: string | null
  score: number
  latest_on: string
  work_contacts: number
  personal_contacts: number
  reasons: SignalReason[]
  reason: string
  added_by_cuto: boolean
}

export interface TopBrands {
  ready_total: number
  needs_contacts_total: number
  items: TopBrand[]
}

/**
 * The "top brands to contact" list (outreach_brand_top()), with the reasons
 * and their sources. Members pass their own id as owner (the route forces it).
 */
export async function loadTopBrands(
  supabase: Supabase, opts: { limit?: number; view?: TopView; owner?: string | null; lists?: string[] },
): Promise<TopBrands> {
  const { data, error } = await supabase.rpc('outreach_brand_top', {
    p: { limit: opts.limit ?? TOP_DEFAULT, view: opts.view ?? 'ready', owner: opts.owner ?? null, lists: opts.lists?.length ? opts.lists : [...SIGNAL_LISTS] },
  })
  if (error) {throw error}
  const payload = (data ?? {}) as { ready_total?: number; needs_contacts_total?: number; items?: Omit<TopBrand, 'reasons' | 'reason' | 'owner_name' | 'added_by_cuto'>[] }
  const items = payload.items ?? []
  const ids = items.map((i) => i.lead_id)
  const [signals, team, sources] = await Promise.all([
    loadBrandSignals(supabase, ids),
    items.some((i) => i.owner_user_id) ? loadTeam(supabase) : Promise.resolve([]),
    ids.length > 0 ? supabase.from('outreach_brands').select('lead_id, source').in('lead_id', ids) : Promise.resolve({ data: [], error: null }),
  ])
  if (sources.error) {throw sources.error}
  const cuto = new Set((sources.data ?? []).filter((r) => addedByCuto(r.source)).map((r) => r.lead_id as string))
  const names = teamNameMap(team)
  const today = karachiToday()
  return {
    ready_total: Number(payload.ready_total) || 0,
    needs_contacts_total: Number(payload.needs_contacts_total) || 0,
    items: items.map((i) => {
      const { reasons } = brandScore(signals.get(i.lead_id) ?? [], today)
      return { ...i, owner_name: i.owner_user_id ? names.get(i.owner_user_id) ?? null : null, reasons, reason: reasonLine(reasons), added_by_cuto: cuto.has(i.lead_id) }
    }),
  }
}

export interface BriefingTopBrands {
  ready: number
  needs_contacts: number
  top: { lead_id: string; company: string | null; score: number; reason: string }[]
}

/** The briefing's line: counts and the best 5 ready brands. undefined before schema 25. */
export async function briefingTopBrands(supabase: Supabase): Promise<BriefingTopBrands | undefined> {
  if (!(await outreachFeatures(supabase)).brandSignals) {return undefined}
  const t = await loadTopBrands(supabase, { limit: 5, view: 'ready' })
  return {
    ready: t.ready_total,
    needs_contacts: t.needs_contacts_total,
    top: t.items.map((i) => ({ lead_id: i.lead_id, company: i.company, score: i.score, reason: i.reason })),
  }
}

export type SightingOutcome =
  | { ok: true; brand_lead_id: string; brand_created: boolean; duplicate: boolean; sighting_id: string }
  | { ok: false; status: number; error: string; code: string | null }

/**
 * Adds one validated sighting (and its signal) as this caller. People: 'person'; the Cuto key: 'cuto'.
 * capped: schema 26 (features.sightingCap). From it a key adds at most
 * SIGHTING_NEW_BRANDS_PER_DAY new brands per Karachi day (SQL, one lock per
 * key). Before it the SQL has no cap, so a key may record sightings only of
 * brands the CRM already has.
 */
export async function addSighting(supabase: Supabase, caller: OutreachCaller, v: SightingValues, capped: boolean): Promise<SightingOutcome> {
  // The cap counts per key: an agent call without one never runs uncapped.
  if (caller.isAgent && !caller.agentKeyId) {return { ok: false, status: 403, error: 'Agent key missing.', code: 'outreach_forbidden' }}
  if (caller.isAgent && !capped && !v.brand_lead_id) {
    const domain = normalizeDomain(v.brand_domain)
    const { data: known, error: knownErr } = domain
      ? await supabase.from('outreach_brands').select('lead_id').eq('domain_norm', domain).limit(1)
      : { data: [], error: null }
    if (knownErr) {throw knownErr}
    if (!known || known.length === 0) {
      return { ok: false, status: 409, error: NEEDS_SIGHTING_CAP_MIGRATION.error, code: NEEDS_SIGHTING_CAP_MIGRATION.code }
    }
  }
  const args: Record<string, unknown> = {
    p_brand_lead_id: v.brand_lead_id, p_brand_name: v.brand_name, p_brand_domain: v.brand_domain,
    p_creator_lead_id: v.creator_lead_id, p_content_url: v.content_url, p_platform: v.platform, p_seen_on: v.seen_on,
    p_evidence_type: v.evidence_type, p_note: v.note, p_via: caller.isAgent ? 'cuto' : 'person', p_user_id: caller.userId,
  }
  if (capped) {
    args.p_agent_key_id = caller.isAgent ? caller.agentKeyId : null
    args.p_max_new_brands = caller.isAgent ? SIGHTING_NEW_BRANDS_PER_DAY : null
  }
  const { data, error } = await supabase.rpc('outreach_brand_sighting_add', args)
  if (error) {
    const mapped = mapDbError(error)
    if (mapped) {return { ok: false, status: mapped.status, error: mapped.message, code: mapped.code }}
    throw error
  }
  const d = (data ?? {}) as { brand_lead_id: string; brand_created: boolean; duplicate: boolean; sighting: { id: string } }
  return { ok: true, brand_lead_id: d.brand_lead_id, brand_created: !!d.brand_created, duplicate: !!d.duplicate, sighting_id: d.sighting?.id }
}
