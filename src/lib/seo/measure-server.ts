import { createServerSupabase } from '@/lib/db'
import { GSC_LAG_DAYS, MEASURE_WINDOW_DAYS } from '@/lib/seo/limits'
import { measureDueAfterDays, measureWindows, MEASURE_MAX_ROUNDS } from '@/lib/seo/measure'

type Supabase = ReturnType<typeof createServerSupabase>

// Server side of the 28-day measurement (v4.1 section 9): which applied
// changes are due, and for each one what overlapped its windows, how many
// Search Console days are missing, and signups whose first landing page is
// the page. The agent adds the Search Console totals and the verdict.

const DAY = 86_400_000

/** outreach_settings key holding the site notes (releases, outages, campaigns). */
export const SITE_NOTES_KEY = 'seo_site_notes'
export const SITE_NOTES_MAX = 200

export interface SiteNote {
  id: string
  from: string
  to: string
  note: string
  by: string | null
  at: string
}

export async function loadSiteNotes(supabase: Supabase): Promise<SiteNote[]> {
  const { data, error } = await supabase.from('outreach_settings').select('value').eq('key', SITE_NOTES_KEY).maybeSingle()
  if (error) {throw error}
  const v = data?.value
  return Array.isArray(v) ? (v as SiteNote[]).filter((n) => n && typeof n.from === 'string' && typeof n.to === 'string') : []
}

export async function saveSiteNotes(supabase: Supabase, notes: SiteNote[], userId: string): Promise<void> {
  const { error } = await supabase.from('outreach_settings').upsert({
    key: SITE_NOTES_KEY, value: notes.slice(-SITE_NOTES_MAX), updated_by: userId, updated_at: new Date().toISOString(),
  })
  if (error) {throw error}
}

const overlapsRange = (aFrom: string, aTo: string, bFrom: string, bTo: string) => aFrom <= bTo && bFrom <= aTo

interface LogRow {
  id: string
  proposal_id: string | null
  path: string
  field: string
  applied_at: string
  rolled_back_at: string | null
  measured_at: string | null
  measure: Record<string, unknown> | null
  outcome: string | null
}

export interface DueMeasurement {
  proposal_id: string
  path: string
  applied_at: string
  title: string | null
  kind: string | null
  query: string | null
  round: number
  before: { from: string; to: string }
  after: { from: string; to: string }
  overlaps: string[]
  missing_days: { before: number; after: number }
  signups_before: number | null
  signups_after: number | null
  /** The last Search Console day we hold (the verdict's data-through date). */
  gsc_last_date: string | null
}

async function gscDays(supabase: Supabase, from: string, to: string): Promise<number> {
  const { data, error } = await supabase.rpc('seo_gsc_days', { p_from: from, p_to: to })
  if (error) {throw error}
  return Number(data) || 0
}

const windowDays = (w: { from: string; to: string }) => Math.round((Date.parse(w.to) - Date.parse(w.from)) / DAY) + 1

async function pageSignups(supabase: Supabase, path: string, w: { from: string; to: string }): Promise<number> {
  const { data, error } = await supabase.rpc('seo_signups_by_landing', {
    p_from: `${w.from}T00:00:00Z`, p_to: new Date(Date.parse(w.to) + DAY).toISOString(), p_path: path,
  })
  if (error) {throw error}
  return ((data ?? []) as { signups: number }[]).reduce((n, r) => n + (Number(r.signups) || 0), 0)
}

/** First signup with a landing page recorded: before it, landing-page counts would read as zero, so they are left out. */
async function landingTrackingStart(supabase: Supabase): Promise<string | null> {
  const { data, error } = await supabase.from('users').select('first_landing_at').not('first_landing_at', 'is', null)
    .order('first_landing_at', { ascending: true }).limit(1).maybeSingle()
  if (error) {throw error}
  return data?.first_landing_at ?? null
}

/**
 * Changes ready to measure: round 1 once the after window plus the Search
 * Console lag has passed, round 2 for a watch verdict 28 days later. Not
 * rolled back. One entry per proposal.
 */
export async function loadDueMeasurements(supabase: Supabase, now = new Date(), limit = 20): Promise<DueMeasurement[]> {
  const round1Cutoff = new Date(now.getTime() - measureDueAfterDays(1, MEASURE_WINDOW_DAYS, GSC_LAG_DAYS) * DAY).toISOString()
  const round2Cutoff = new Date(now.getTime() - measureDueAfterDays(MEASURE_MAX_ROUNDS, MEASURE_WINDOW_DAYS, GSC_LAG_DAYS) * DAY).toISOString()
  const [r1, r2] = await Promise.all([
    supabase.from('seo_changes_log').select('id, proposal_id, path, field, applied_at, rolled_back_at, measured_at, measure, outcome')
      .lte('applied_at', round1Cutoff).is('measured_at', null).is('rolled_back_at', null).not('proposal_id', 'is', null)
      .order('applied_at').limit(200),
    supabase.from('seo_changes_log').select('id, proposal_id, path, field, applied_at, rolled_back_at, measured_at, measure, outcome')
      .lte('applied_at', round2Cutoff).eq('outcome', 'watch').eq('measure->>round', '1').is('rolled_back_at', null).not('proposal_id', 'is', null)
      .order('applied_at').limit(200),
  ])
  if (r1.error) {throw r1.error}
  if (r2.error) {throw r2.error}

  const byProposal = new Map<string, { row: LogRow; round: number }>()
  for (const row of (r1.data ?? []) as LogRow[]) {byProposal.set(row.proposal_id as string, { row, round: 1 })}
  for (const row of (r2.data ?? []) as LogRow[]) {
    if (!byProposal.has(row.proposal_id as string)) {byProposal.set(row.proposal_id as string, { row, round: 2 })}
  }
  const picked = Array.from(byProposal.values()).slice(0, limit)
  if (!picked.length) {return []}

  const ids = picked.map((p) => p.row.proposal_id as string)
  const paths = Array.from(new Set(picked.map((p) => p.row.path)))
  const [props, pathLogs, notes, gscLast, trackingStart] = await Promise.all([
    supabase.from('seo_proposals').select('id, title, kind, query').in('id', ids),
    supabase.from('seo_changes_log').select('proposal_id, path, field, applied_at, rolled_back_at').in('path', paths).limit(2000),
    loadSiteNotes(supabase),
    supabase.from('gsc_daily').select('date').order('date', { ascending: false }).limit(1).maybeSingle(),
    landingTrackingStart(supabase),
  ])
  if (props.error) {throw props.error}
  if (pathLogs.error) {throw pathLogs.error}
  if (gscLast.error) {throw gscLast.error}
  const propById = new Map((props.data ?? []).map((p) => [p.id, p]))

  const out: DueMeasurement[] = []
  for (const { row, round } of picked) {
    const w = measureWindows(row.applied_at, MEASURE_WINDOW_DAYS, round)
    const from = w.before.from
    const to = w.after.to
    const overlaps: string[] = []
    for (const l of pathLogs.data ?? []) {
      if (l.path !== row.path || l.proposal_id === row.proposal_id) {continue}
      const day = l.applied_at.slice(0, 10)
      if (day >= from && day <= to) {overlaps.push(`another change to ${l.field} on this page on ${day}`)}
      const rb = l.rolled_back_at?.slice(0, 10)
      if (rb && rb >= from && rb <= to) {overlaps.push(`a rollback of ${l.field} on this page on ${rb}`)}
    }
    for (const n of notes) {
      if (overlapsRange(n.from, n.to, from, to)) {overlaps.push(`site note ${n.from === n.to ? n.from : `${n.from} to ${n.to}`}: ${n.note}`)}
    }
    const [daysBefore, daysAfter] = await Promise.all([gscDays(supabase, w.before.from, w.before.to), gscDays(supabase, w.after.from, w.after.to)])
    let signupsBefore: number | null = null
    let signupsAfter: number | null = null
    if (trackingStart && trackingStart.slice(0, 10) <= w.before.from) {
      ;[signupsBefore, signupsAfter] = await Promise.all([pageSignups(supabase, row.path, w.before), pageSignups(supabase, row.path, w.after)])
    }
    const p = propById.get(row.proposal_id as string)
    out.push({
      proposal_id: row.proposal_id as string,
      path: row.path,
      applied_at: row.applied_at,
      title: p?.title ?? null,
      kind: p?.kind ?? null,
      query: p?.query ?? null,
      round,
      before: w.before,
      after: w.after,
      overlaps: Array.from(new Set(overlaps)),
      missing_days: { before: Math.max(0, windowDays(w.before) - daysBefore), after: Math.max(0, windowDays(w.after) - daysAfter) },
      signups_before: signupsBefore,
      signups_after: signupsAfter,
      gsc_last_date: gscLast.data?.date ?? null,
    })
  }
  return out
}

export interface LandingSignupRow {
  landing_page: string | null
  user_type: 'brand' | 'creator'
  signups: number
  with_profile: number
}

/** Signups by first landing page and user type (users table, first-party). */
export async function signupsByLanding(supabase: Supabase, from: Date, to: Date): Promise<LandingSignupRow[]> {
  const { data, error } = await supabase.rpc('seo_signups_by_landing', { p_from: from.toISOString(), p_to: to.toISOString() })
  if (error) {throw error}
  return (data ?? []) as LandingSignupRow[]
}

/** Measured verdicts and approval decisions per proposal kind, last 90 days (for scoredDownKinds()). */
export async function loadKindScores(supabase: Supabase, now = new Date()) {
  const since = new Date(now.getTime() - 90 * DAY).toISOString()
  const [logs, props] = await Promise.all([
    supabase.from('seo_changes_log').select('proposal_id, outcome').gte('applied_at', since).not('outcome', 'is', null).limit(2000),
    supabase.from('seo_proposals').select('id, kind, status').gte('created_at', since).in('status', ['approved', 'applied', 'rolled_back', 'done', 'rejected']).limit(2000),
  ])
  if (logs.error) {throw logs.error}
  if (props.error) {throw props.error}
  const kindOf = new Map((props.data ?? []).map((p) => [p.id, p.kind as string]))
  const scores = new Map<string, { kind: string; keep: number; watch: number; rollback: number; inconclusive: number; approved: number; rejected: number }>()
  const get = (kind: string) => {
    let s = scores.get(kind)
    if (!s) {
      s = { kind, keep: 0, watch: 0, rollback: 0, inconclusive: 0, approved: 0, rejected: 0 }
      scores.set(kind, s)
    }
    return s
  }
  const seen = new Set<string>()
  for (const l of logs.data ?? []) {
    if (!l.proposal_id || seen.has(l.proposal_id)) {continue}
    seen.add(l.proposal_id)
    const kind = kindOf.get(l.proposal_id)
    if (!kind) {continue}
    const s = get(kind)
    const outcome = String(l.outcome)
    if (outcome === 'keep' || outcome === 'watch' || outcome === 'rollback' || outcome === 'inconclusive') {s[outcome]++}
  }
  for (const p of props.data ?? []) {
    const s = get(p.kind)
    if (p.status === 'rejected') {s.rejected++} else {s.approved++}
  }
  return Array.from(scores.values())
}
