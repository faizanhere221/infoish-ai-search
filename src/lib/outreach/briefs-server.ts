import { createServerSupabase } from '@/lib/db'
import { NICHES } from '@/utils/constants'
import { karachiToday } from '@/lib/outreach/rules'
import { searchCreatorDb } from '@/lib/outreach/database-server'
import {
  briefMissing, briefSearchFilters, briefStale, feeMinimum, MANAGED_FEE_MIN_SETTING, MAX_ACTIVE_SHORTLISTS, parseFeeMinimums, pickShortlist,
  rankCandidates, SHORTLIST_CANDIDATES, workingDaysSince, type BriefRow, type BriefValues, type Candidate, type LeftOut, type ShortlistRow,
  type ShortlistTotals,
} from '@/lib/outreach/shortlist'
import { NEEDS_BUDGET_BASIS_MIGRATION } from '@/lib/outreach/schema'
import type { OutreachCaller } from '@/lib/outreach/server'

type Supabase = ReturnType<typeof createServerSupabase>

// Server side of brand briefs and the shortlist builder (schema 27). Pure
// rules: shortlist.ts.

// Every column: budget_basis exists from schema 28 only, and a missing
// column in a named select fails the read (briefFromDb() fills the default).
export const BRIEF_COLUMNS = '*'

/**
 * The brief values to write. Before schema 28 there is no budget_basis
 * column: a per_creator brief (the default, how every brief reads then) is
 * saved without it; asking for a total budget answers 409 "run the migration".
 */
export function briefWriteValues(values: BriefValues, budgetBasis: boolean): { row: Record<string, unknown> } | { conflict: typeof NEEDS_BUDGET_BASIS_MIGRATION } {
  if (budgetBasis) {return { row: { ...values } }}
  if (values.budget_basis === 'total') {return { conflict: NEEDS_BUDGET_BASIS_MIGRATION }}
  const row: Record<string, unknown> = { ...values }
  delete row.budget_basis
  return { row }
}

/** The deal fee minimums outside USD (outreach_settings.managed_fee_minimums; defaults GBP 80, EUR 90). */
export async function loadFeeMinimums(supabase: Supabase): Promise<Record<string, number>> {
  const { data, error } = await supabase.from('outreach_settings').select('value').eq('key', MANAGED_FEE_MIN_SETTING).maybeSingle()
  if (error) {throw error}
  return parseFeeMinimums(data?.value)
}

/** NICHES names only (the same list as the Client Database). */
export function nicheErrors(niches: string[]): string | null {
  const bad = niches.filter((n) => !(NICHES as readonly string[]).includes(n))
  return bad.length ? `Not in the niche list: ${bad.join(', ')}` : null
}

export function briefFromDb(r: Record<string, unknown>): BriefRow {
  const num = (v: unknown) => (v === null || v === undefined ? null : Number(v))
  return {
    ...(r as unknown as BriefRow), budget_min: num(r.budget_min), budget_max: num(r.budget_max), budget_currency: String(r.budget_currency ?? 'USD').trim(),
    budget_basis: r.budget_basis === 'total' ? 'total' : 'per_creator',
  }
}

export interface BriefView extends BriefRow {
  missing: string[]
  qualified: boolean
  working_days_since_confirmed: number
  stale: boolean
}

export function briefView(b: BriefRow, today = karachiToday()): BriefView {
  const confirmedOn = new Date(new Date(b.confirmed_at).getTime() + 5 * 3_600_000).toISOString().slice(0, 10)
  const missing = briefMissing(b)
  return { ...b, missing, qualified: missing.length === 0, working_days_since_confirmed: workingDaysSince(confirmedOn, today), stale: briefStale(confirmedOn, today) }
}

export async function loadBriefs(supabase: Supabase, leadId: string): Promise<BriefView[]> {
  const { data, error } = await supabase.from('brand_briefs').select(BRIEF_COLUMNS).eq('lead_id', leadId).order('created_at', { ascending: false }).limit(20)
  if (error) {throw error}
  return (data ?? []).map((r) => briefView(briefFromDb(r as Record<string, unknown>)))
}

export async function loadBrief(supabase: Supabase, id: string): Promise<BriefRow | null> {
  const { data, error } = await supabase.from('brand_briefs').select(BRIEF_COLUMNS).eq('id', id).maybeSingle()
  if (error) {throw error}
  return data ? briefFromDb(data as Record<string, unknown>) : null
}

export async function activeShortlists(supabase: Supabase): Promise<number> {
  const { count, error } = await supabase.from('brand_briefs').select('id', { count: 'exact', head: true }).eq('status', 'shortlisting')
  if (error) {throw error}
  return count ?? 0
}

export interface ShortlistPreview {
  brief: BriefView
  rows: ShortlistRow[]
  totals: ShortlistTotals
  more: ShortlistRow[] // ranked, fit, not taken (past the size wanted)
  left_out: LeftOut[]
  candidates: number
  // The deal minimum in the brief's currency; null = none set on the Team
  // page, and the build refuses to queue (the minimum is never skipped).
  fee_minimum: number | null
  active_shortlists: number
  max_active: number
}

/**
 * Builds the shortlist for a brief from the Creator Database (as an admin:
 * every entry, blocked creators left out by the search), ranked and cut to
 * the budget by the pure rules. Writes nothing.
 */
export async function previewShortlist(supabase: Supabase, caller: OutreachCaller, brief: BriefRow, opts: { size?: number | null; exclude?: string[] }): Promise<ShortlistPreview> {
  const values: BriefValues = brief
  const [found, active, minimums] = await Promise.all([
    searchCreatorDb(supabase, caller, briefSearchFilters(values), SHORTLIST_CANDIDATES, 0),
    activeShortlists(supabase),
    loadFeeMinimums(supabase),
  ])
  const feeMin = feeMinimum(values.budget_currency, minimums)
  const exclude = new Set(opts.exclude ?? [])
  const cands: Candidate[] = found.rows.filter((r) => !exclude.has(r.lead_id)).map((r) => ({
    lead_id: r.lead_id, name: r.name, profile_url: r.profile_url, niche: r.niche, availability: r.availability,
    audience_countries: r.audience_countries ?? [], followers: r.followers ?? {}, rates: r.rates ?? [],
    vetting: r.vetting, blocked: !!r.blocked,
  }))
  const { ranked, leftOut } = rankCandidates(cands, values)
  const { rows, overBudget, totals } = pickShortlist(ranked, values, opts.size, feeMin)
  const taken = new Set(rows.map((r) => r.lead_id))
  const over = new Set(overBudget.map((o) => o.lead_id))
  return {
    brief: briefView(brief),
    rows, totals,
    more: ranked.filter((r) => !taken.has(r.lead_id) && !over.has(r.lead_id)).slice(0, 20),
    left_out: [...overBudget, ...leftOut.filter((l) => !exclude.has(l.lead_id))],
    candidates: found.total,
    fee_minimum: feeMin,
    active_shortlists: active,
    max_active: MAX_ACTIVE_SHORTLISTS,
  }
}

/**
 * A rejected shortlist frees its brief's slot: the brief goes back to open
 * when nothing else is waiting or approved for it. Errors are reported, never
 * thrown: the decision itself is already saved.
 */
export async function releaseBriefAfterReject(supabase: Supabase, briefId: string): Promise<void> {
  const { data, error } = await supabase.from('approvals').select('id')
    .eq('type', 'shortlist').in('status', ['pending', 'approved', 'edited']).eq('context->>brief_id', briefId).limit(1)
  if (error) {throw error}
  if (data && data.length > 0) {return}
  const { error: upErr } = await supabase.from('brand_briefs').update({ status: 'open', updated_at: new Date().toISOString() })
    .eq('id', briefId).eq('status', 'shortlisting')
  if (upErr) {throw upErr}
}
