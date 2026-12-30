import { createServerSupabase } from '@/lib/db'
import { captureError } from '@/lib/error-tracking'
import { NICHES } from '@/utils/constants'
import { countryCode } from '@/lib/outreach/database'
import {
  DISCOVERY_CAP_PER_DAY, SKIP_REASON_LABELS, validateBrandCandidate, validateCreatorCandidate, validateRequest,
  type DiscoveryKind, type RequestValues, type SkipReason,
} from '@/lib/outreach/discovery'
import { karachiToday } from '@/lib/outreach/rules'
import { mapDbError, type OutreachCaller } from '@/lib/outreach/server'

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
