// Pure rules for brand briefs and the shortlist builder (schema 27,
// supabase/outreach_briefs_migration.sql). Erasable TS, relative imports
// only: scripts/outreach-check.mjs imports this file with Node's type
// stripping.
//
// A shortlist starts only from a qualified brief recorded on the brand lead:
// a budget, a market (countries), a niche and a timeline (a start date or a
// deadline). briefMissing() mirrors outreach_brief_missing() in SQL: change
// both. The builder ranks Creator Database entries with fixed rules on what
// the team recorded (vetting, audience countries, niche, rates, availability).
// It never uses YouTube API data: no subscribers, views or scores from them.

import { cheapestAndTypical, countryCode, DB_PLATFORMS, formatMoney, RATE_FORMAT_LABELS, RATE_FORMATS, type RateFormat, type RateLike } from './database.ts'
import { shortlistEligible, verifiedLine, type VettingSummary } from './vetting.ts'

export const BRIEF_STATUSES = ['open', 'shortlisting', 'closed'] as const
export type BriefStatus = (typeof BRIEF_STATUSES)[number]
export const BRIEF_CLOSE_REASONS = ['won', 'lost', 'no_reply', 'not_a_fit', 'other'] as const
export const BRIEF_CLOSE_LABELS: Record<(typeof BRIEF_CLOSE_REASONS)[number], string> = {
  won: 'Won', lost: 'Lost', no_reply: 'No reply', not_a_fit: 'Not a fit', other: 'Other',
}
export const BRIEF_REQUIRED = ['budget', 'market', 'niche', 'timeline'] as const
export type BriefRequirement = (typeof BRIEF_REQUIRED)[number]
export const BRIEF_REQUIRED_LABELS: Record<BriefRequirement, string> = {
  budget: 'Budget', market: 'Market (countries)', niche: 'Niche', timeline: 'Timeline (start date or deadline)',
}

// v4.1 section 3: at most 3 active shortlists; a brief older than 5 working
// days needs reconfirming before a shortlist starts.
export const MAX_ACTIVE_SHORTLISTS = 3
export const BRIEF_STALE_WORKING_DAYS = 5
export const SHORTLIST_DEFAULT_SIZE = 5
export const SHORTLIST_MAX_SIZE = 50
// Infoishai's fee on a managed deal (Terms, "Managed Deals"): 10% of each
// creator fee, at least $100 per deal (once, on the total).
export const MANAGED_FEE_RATE = 0.1
export const MANAGED_FEE_MIN_USD = 100
// The minimum in other currencies: fixed equivalents set by a super admin
// (outreach_settings.managed_fee_minimums, schema 28). USD is never a setting.
export const MANAGED_FEE_MIN_DEFAULTS: Record<string, number> = { GBP: 80, EUR: 90 }
export const MANAGED_FEE_MIN_SETTING = 'managed_fee_minimums'

/** The deal fee minimum for a currency: USD $100, else the setting (defaults GBP 80, EUR 90), null when none is set. */
export function feeMinimum(currency: string, settings: Record<string, number> | null | undefined): number | null {
  const c = currency.toUpperCase()
  if (c === 'USD') {return MANAGED_FEE_MIN_USD}
  const v = { ...MANAGED_FEE_MIN_DEFAULTS, ...(settings ?? {}) }[c]
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null
}

/** Reads the stored setting: { CODE: amount > 0 }; anything else is dropped. USD is ignored. */
export function parseFeeMinimums(value: unknown): Record<string, number> {
  const out: Record<string, number> = {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) {return out}
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const code = k.toUpperCase()
    const n = typeof v === 'number' ? v : Number(v)
    if (/^[A-Z]{3}$/.test(code) && code !== 'USD' && Number.isFinite(n) && n > 0 && n < 1e7) {out[code] = Math.round(n * 100) / 100}
  }
  return out
}

// per_creator: budget_max is the most one creator costs (rate plus our 10%);
// total: budget_max is the whole deal. Default per_creator (schema 28).
export const BUDGET_BASES = ['per_creator', 'total'] as const
export type BudgetBasis = (typeof BUDGET_BASES)[number]
export const BUDGET_BASIS_LABELS: Record<BudgetBasis, string> = { per_creator: 'Per creator', total: 'Total for the deal' }
// Candidates read from the Creator Database per build.
export const SHORTLIST_CANDIDATES = 300

export interface BriefValues {
  budget_min: number | null
  budget_max: number | null
  budget_currency: string
  budget_basis: BudgetBasis
  countries: string[]
  niches: string[]
  platforms: string[]
  formats: string[]
  creators_wanted: number | null
  timeline_start: string | null
  timeline_end: string | null
  deliverables: string | null
  source: string | null
  notes: string | null
}

export interface BriefRow extends BriefValues {
  id: string
  lead_id: string
  version: number
  status: BriefStatus
  confirmed_at: string
  created_by: string | null
  created_at: string
  updated_at: string
  closed_at: string | null
  close_reason: string | null
  shortlists_built: number
}

const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`))
const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
function amount(v: unknown): number | null | 'bad' {
  if (v === null || v === undefined || v === '') {return null}
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[,\s$]/g, ''))
  return Number.isFinite(n) && n >= 0 && n < 1e10 ? Math.round(n * 100) / 100 : 'bad'
}
function list(v: unknown, max: number): string[] {
  const raw = Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : []
  return [...new Set(raw.map((x) => text(x)).filter(Boolean).map((x) => x.slice(0, 100)))].slice(0, max)
}

/** What a brief still lacks before a shortlist can start. Mirrors outreach_brief_missing(). */
export function briefMissing(b: Pick<BriefValues, 'budget_min' | 'budget_max' | 'countries' | 'niches' | 'timeline_start' | 'timeline_end'>): BriefRequirement[] {
  const out: BriefRequirement[] = []
  if (b.budget_max === null && b.budget_min === null) {out.push('budget')}
  if (!b.countries?.length) {out.push('market')}
  if (!b.niches?.length) {out.push('niche')}
  if (!b.timeline_start && !b.timeline_end) {out.push('timeline')}
  return out
}

/** Working days (Mon to Fri) after the day the brief was confirmed, up to today. Mirrors outreach_working_days_since(). */
export function workingDaysSince(confirmedOn: string, today: string): number {
  if (!isDate(confirmedOn) || !isDate(today) || today <= confirmedOn) {return 0}
  let n = 0
  const d = new Date(`${confirmedOn}T00:00:00Z`)
  const end = new Date(`${today}T00:00:00Z`)
  for (d.setUTCDate(d.getUTCDate() + 1); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    const wd = d.getUTCDay()
    if (wd !== 0 && wd !== 6) {n += 1}
  }
  return n
}

export function briefStale(confirmedOn: string, today: string): boolean {
  return workingDaysSince(confirmedOn, today) > BRIEF_STALE_WORKING_DAYS
}

/** Checks a brief from the form or the API. niches are checked against NICHES by the route. */
export function validateBrief(input: unknown): { values: BriefValues | null; errors: Record<string, string> } {
  const errors: Record<string, string> = {}
  const p = (input && typeof input === 'object' && !Array.isArray(input) ? input : {}) as Record<string, unknown>
  const min = amount(p.budget_min)
  const max = amount(p.budget_max)
  if (min === 'bad') {errors.budget_min = 'A number, 0 or more.'}
  if (max === 'bad') {errors.budget_max = 'A number, 0 or more.'}
  if (typeof min === 'number' && typeof max === 'number' && min > max) {errors.budget_max = 'The top of the budget is below the bottom.'}
  const currency = (text(p.budget_currency) || 'USD').toUpperCase()
  const basisIn = text(p.budget_basis) || 'per_creator'
  if (!(BUDGET_BASES as readonly string[]).includes(basisIn)) {errors.budget_basis = 'Per creator or total.'}
  const basis = basisIn as BudgetBasis
  if (!/^[A-Z]{3}$/.test(currency)) {errors.budget_currency = 'A 3-letter currency code (USD).'}
  const countries: string[] = []
  for (const c of list(p.countries, 30)) {
    const code = countryCode(c)
    if (!code) {errors.countries = `Not a country: ${c}`; break}
    if (!countries.includes(code)) {countries.push(code)}
  }
  const niches = list(p.niches, 10)
  const platforms = list(p.platforms, 5)
  if (platforms.some((x) => !(DB_PLATFORMS as readonly string[]).includes(x))) {errors.platforms = 'Unknown platform.'}
  const formats = list(p.formats, 11)
  if (formats.some((x) => !(RATE_FORMATS as readonly string[]).includes(x))) {errors.formats = 'Unknown format.'}
  let wanted: number | null = null
  if (p.creators_wanted !== null && p.creators_wanted !== undefined && p.creators_wanted !== '') {
    const n = Number(p.creators_wanted)
    if (!Number.isInteger(n) || n < 1 || n > SHORTLIST_MAX_SIZE) {errors.creators_wanted = `1 to ${SHORTLIST_MAX_SIZE}.`}
    else {wanted = n}
  }
  const start = text(p.timeline_start) || null
  const end = text(p.timeline_end) || null
  if (start && !isDate(start)) {errors.timeline_start = 'Use YYYY-MM-DD.'}
  if (end && !isDate(end)) {errors.timeline_end = 'Use YYYY-MM-DD.'}
  if (start && end && isDate(start) && isDate(end) && end < start) {errors.timeline_end = 'The deadline is before the start.'}
  const long = (k: 'deliverables' | 'source' | 'notes', maxLen: number) => {
    const v = text(p[k])
    if (v.length > maxLen) {errors[k] = `At most ${maxLen} characters.`}
    return v || null
  }
  const values: BriefValues = {
    budget_min: typeof min === 'number' ? min : null,
    budget_max: typeof max === 'number' ? max : null,
    budget_currency: currency,
    budget_basis: basis,
    countries, niches, platforms, formats,
    creators_wanted: wanted,
    timeline_start: start, timeline_end: end,
    deliverables: long('deliverables', 1000), source: long('source', 500), notes: long('notes', 2000),
  }
  return Object.keys(errors).length ? { values: null, errors } : { values, errors }
}

/** The search outreach_db_creator_search() runs for a brief (blocked creators always left out). */
export function briefSearchFilters(b: BriefValues): Record<string, unknown> {
  return {
    q: null, niches: b.niches, countries: b.countries, platforms: b.platforms, formats: b.formats,
    availability: [], tags: [], max_price: null, currency: b.budget_currency,
    min_rating: null, owner: null, sort: 'price', dir: 'asc', blocked: 'exclude',
  }
}

// ─── Ranking ─────────────────────────────────────────────────────────────────

export interface Candidate {
  lead_id: string
  name: string | null
  profile_url: string | null
  niche: string | null
  availability: string | null
  audience_countries: string[]
  followers: Record<string, number> // typed in the Database entry, never from the API
  rates: RateLike[]
  vetting?: VettingSummary
  blocked?: boolean
}

export interface ShortlistRow {
  lead_id: string
  name: string
  link: string | null
  platform: string
  format: string
  price: number
  currency: string
  fee: number // Infoishai's 10% of this creator fee
  followers: number | null
  verified_on: string | null
  points: number
  why: string[]
}

export interface LeftOut { lead_id: string; name: string | null; reason: string }

export interface ShortlistTotals {
  currency: string
  budget_basis: BudgetBasis
  fee_minimum: number | null // the deal minimum in this currency; null = none set (the build refuses to queue)
  creators_subtotal: number
  fee_rows_sum: number // sum of the 10% row fees
  infoishai_fee: number // max(10% of the subtotal, $100 minimum)
  minimum_applied: boolean
  total: number
  budget_max: number | null
  within_budget: boolean // total: the deal total; per_creator: every creator's rate plus 10%
}

const round2 = (n: number) => Math.round(n * 100) / 100

// "US 42%" / "US" → "US".
function audienceCodes(entries: string[]): string[] {
  return entries.map((e) => countryCode(String(e).replace(/\s*\d+(\.\d+)?\s*%\s*$/, '').trim())).filter((x): x is string => !!x)
}

function nicheMatches(leadNiche: string | null, niches: string[]): boolean {
  const n = (leadNiche ?? '').trim().toLowerCase()
  if (!n) {return false}
  return niches.some((x) => { const v = x.toLowerCase(); return n.includes(v) || v.includes(n) })
}

// The rate the brief asks for: the cheapest in the brief's formats and
// platforms and currency (cheapestAndTypical, the same maths as the table).
function pickRate(c: Candidate, b: BriefValues): { platform: string; format: string; price: number; currency: string } | null {
  const usable = c.rates.filter((r) =>
    r.currency.toUpperCase() === b.budget_currency
    && (!b.formats.length || b.formats.includes(r.format))
    && (!b.platforms.length || b.platforms.includes(r.platform)))
  if (!usable.length) {return null}
  const { cheapest } = cheapestAndTypical(usable, { currency: b.budget_currency })
  const best = usable.find((r) => Number(r.price) === cheapest) ?? usable[0]
  return { platform: best.platform, format: best.format, price: Number(best.price), currency: b.budget_currency }
}

/** One creator's cost against a per-creator budget: the rate plus Infoishai's 10%. */
export const creatorCost = (price: number) => round2(price + round2(price * MANAGED_FEE_RATE))

/**
 * Ranks the candidates for a brief. Left out (with the reason): blocked,
 * no green or amber vetting check from the last 90 days, booked, no rate in
 * the brief's currency / format / platform, a single rate above the budget
 * (per_creator: the rate plus our 10% above budget_max; total: the rate
 * alone above it).
 * Points: green vetting 3 (amber 1), audience in a brief country 2, niche
 * match 2, available 1. Ties: cheaper first, then the lead id.
 */
export function rankCandidates(cands: Candidate[], b: BriefValues): { ranked: ShortlistRow[]; leftOut: LeftOut[] } {
  const ranked: ShortlistRow[] = []
  const leftOut: LeftOut[] = []
  const cap = b.budget_max
  for (const c of cands) {
    const out = (reason: string) => leftOut.push({ lead_id: c.lead_id, name: c.name, reason })
    if (c.blocked) {out('blocked from campaigns'); continue}
    const v = c.vetting
    if (!v || !shortlistEligible(v.status)) {out(v ? `vetting ${v.status}` : 'not vetted'); continue}
    if (c.availability === 'booked') {out('booked'); continue}
    const rate = pickRate(c, b)
    if (!rate) {out(`no ${b.budget_currency} rate${b.formats.length ? ` for ${b.formats.map((f) => RATE_FORMAT_LABELS[f as RateFormat] ?? f).join(' / ')}` : ''}`); continue}
    if (cap !== null && b.budget_basis === 'per_creator' && creatorCost(rate.price) > cap) {
      out(`rate ${formatMoney(rate.price, rate.currency)} plus 10% is above the ${formatMoney(cap, rate.currency)} per creator budget`); continue
    }
    if (cap !== null && b.budget_basis !== 'per_creator' && rate.price > cap) {out(`rate ${formatMoney(rate.price, rate.currency)} above the budget`); continue}
    const why: string[] = []
    let points = 0
    if (v.status === 'green') {points += 3; why.push('vetting green')} else {points += 1; why.push('vetting amber')}
    const codes = audienceCodes(c.audience_countries ?? [])
    const hit = b.countries.filter((x) => codes.includes(x))
    if (hit.length) {points += 2; why.push(`audience in ${hit.join(', ')}`)}
    if (nicheMatches(c.niche, b.niches)) {points += 2; why.push(`niche ${c.niche}`)}
    if (c.availability === 'available') {points += 1; why.push('available')}
    const followers = c.followers?.[rate.platform]
    ranked.push({
      lead_id: c.lead_id, name: c.name?.trim() || c.lead_id, link: c.profile_url, platform: rate.platform, format: rate.format,
      price: rate.price, currency: rate.currency, fee: round2(rate.price * MANAGED_FEE_RATE),
      followers: typeof followers === 'number' && followers > 0 ? followers : null,
      verified_on: v.checked_at, points, why,
    })
  }
  ranked.sort((x, y) => y.points - x.points || x.price - y.price || x.lead_id.localeCompare(y.lead_id))
  return { ranked, leftOut }
}

export interface TotalsOptions {
  basis: BudgetBasis
  feeMinimum: number | null // feeMinimum(currency, settings)
}

/** Fees and total for rows: 10% per row, the deal fee max(10% of the subtotal, the minimum). */
export function shortlistTotals(rows: Pick<ShortlistRow, 'price' | 'fee'>[], currency: string, budgetMax: number | null, opts: TotalsOptions): ShortlistTotals {
  const subtotal = round2(rows.reduce((s, r) => s + r.price, 0))
  const feeRows = round2(rows.reduce((s, r) => s + r.fee, 0))
  const pct = round2(subtotal * MANAGED_FEE_RATE)
  const fee = rows.length ? Math.max(pct, opts.feeMinimum ?? 0) : 0
  const total = round2(subtotal + fee)
  const within = budgetMax === null ? true
    : opts.basis === 'per_creator' ? rows.every((r) => creatorCost(r.price) <= budgetMax)
    : total <= budgetMax
  return {
    currency, budget_basis: opts.basis, fee_minimum: opts.feeMinimum,
    creators_subtotal: subtotal, fee_rows_sum: feeRows, infoishai_fee: fee, minimum_applied: rows.length > 0 && fee > pct,
    total, budget_max: budgetMax, within_budget: within,
  }
}

/**
 * Takes the ranked rows in order up to the size wanted. per_creator: every
 * ranked row already fits (rankCandidates left out the rest), no cut across
 * rows. total: only while the deal total (creator fees plus Infoishai's fee)
 * stays within the budget; a row that would pass it is skipped (a cheaper
 * one further down may fit).
 */
export function pickShortlist(ranked: ShortlistRow[], b: BriefValues, size: number | null | undefined, feeMin: number | null): { rows: ShortlistRow[]; overBudget: LeftOut[]; totals: ShortlistTotals } {
  const want = Math.min(Math.max(size ?? b.creators_wanted ?? SHORTLIST_DEFAULT_SIZE, 1), SHORTLIST_MAX_SIZE)
  const opts: TotalsOptions = { basis: b.budget_basis, feeMinimum: feeMin }
  const rows: ShortlistRow[] = []
  const overBudget: LeftOut[] = []
  for (const r of ranked) {
    if (rows.length >= want) {break}
    if (b.budget_basis === 'total') {
      const next = shortlistTotals([...rows, r], b.budget_currency, b.budget_max, opts)
      if (!next.within_budget) {overBudget.push({ lead_id: r.lead_id, name: r.name, reason: 'would take the total over the budget' }); continue}
    }
    rows.push(r)
  }
  return { rows, overBudget, totals: shortlistTotals(rows, b.budget_currency, b.budget_max, opts) }
}

/** The fee line: "Infoishai fee (10%)" or "... (minimum £80 per deal)". */
export function feeLineLabel(t: Pick<ShortlistTotals, 'minimum_applied' | 'fee_minimum' | 'currency'>): string {
  return t.minimum_applied && t.fee_minimum !== null ? `Infoishai fee (minimum ${formatMoney(t.fee_minimum, t.currency)} per deal)` : 'Infoishai fee (10%)'
}

// ─── Output (what the brand sees: no vetting verdict, numbers or notes) ────

const PLATFORM_LABEL: Record<string, string> = { youtube: 'YouTube', linkedin: 'LinkedIn', twitter: 'X', tiktok: 'TikTok', instagram: 'Instagram' }

function csvCell(v: string | number | null): string {
  const s = v === null ? '' : String(v)
  // A leading = + - @ would run as a formula in a spreadsheet.
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

/** The CSV the team sends (opens in Excel / Sheets). One row per creator, then the totals. */
export function shortlistCsv(rows: ShortlistRow[], totals: ShortlistTotals): string {
  const head = ['#', 'Creator', 'Link', 'Platform', 'Format', 'Followers', `Creator fee (${totals.currency})`, `Infoishai fee 10% (${totals.currency})`, 'Verified']
  const lines = [head.map(csvCell).join(',')]
  rows.forEach((r, i) => {
    lines.push([i + 1, r.name, r.link, PLATFORM_LABEL[r.platform] ?? r.platform, RATE_FORMAT_LABELS[r.format as RateFormat] ?? r.format,
      r.followers, r.price.toFixed(2), r.fee.toFixed(2), r.verified_on ? verifiedLine(r.verified_on) : ''].map(csvCell).join(','))
  })
  lines.push('')
  lines.push(['', 'Creator fees', '', '', '', '', totals.creators_subtotal.toFixed(2), '', ''].map(csvCell).join(','))
  lines.push(['', feeLineLabel(totals), '', '', '', '', '', totals.infoishai_fee.toFixed(2), ''].map(csvCell).join(','))
  lines.push(['', 'Total', '', '', '', '', totals.total.toFixed(2), '', ''].map(csvCell).join(','))
  return lines.join('\n') + '\n'
}

/** Plain text to paste into an email. */
export function shortlistPlainText(rows: ShortlistRow[], totals: ShortlistTotals): string {
  const blocks = rows.map((r, i) => {
    const lines = [`${i + 1}. ${r.name}`]
    if (r.link) {lines.push(`   ${r.link}`)}
    lines.push(`   ${PLATFORM_LABEL[r.platform] ?? r.platform}, ${RATE_FORMAT_LABELS[r.format as RateFormat] ?? r.format}: ${formatMoney(r.price, r.currency)}`)
    if (r.verified_on) {lines.push(`   ${verifiedLine(r.verified_on)}`)}
    return lines.join('\n')
  })
  blocks.push([
    `Creator fees: ${formatMoney(totals.creators_subtotal, totals.currency)}`,
    `${feeLineLabel(totals).replace(/ \(/, ': ' + formatMoney(totals.infoishai_fee, totals.currency) + ' (')}`,
    `Total: ${formatMoney(totals.total, totals.currency)}`,
  ].join('\n'))
  return blocks.join('\n\n')
}

/**
 * A brief-built shortlist edited on Approvals (creators taken off): its rows
 * and totals follow the creator_lead_ids left, in the same order. Creators
 * added by hand have no row (no rate picked), so only removals change rows.
 */
export function syncShortlistPayload(payload: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(payload.rows) || typeof payload.totals !== 'object' || payload.totals === null) {return payload}
  const ids = Array.isArray(payload.creator_lead_ids) ? (payload.creator_lead_ids as unknown[]).filter((x): x is string => typeof x === 'string') : []
  const keep = new Set(ids)
  const rows = (payload.rows as ShortlistRow[]).filter((r) => r && keep.has(r.lead_id))
  const t = payload.totals as Partial<ShortlistTotals>
  const currency = typeof t.currency === 'string' ? t.currency : 'USD'
  // Totals built before schema 28 carry no basis / minimum: they were total
  // budgets with the $100 minimum in USD only.
  const basis: BudgetBasis = t.budget_basis === 'per_creator' ? 'per_creator' : 'total'
  const feeMin = typeof t.fee_minimum === 'number' ? t.fee_minimum : t.fee_minimum === null ? null : currency === 'USD' ? MANAGED_FEE_MIN_USD : null
  return { ...payload, rows, totals: shortlistTotals(rows, currency, typeof t.budget_max === 'number' ? t.budget_max : null, { basis, feeMinimum: feeMin }) }
}

// ─── Cuto's review (schema 27, packet 1.4) ───────────────────────────────────
// Cuto reads a pending shortlist in its packet and sends a review note and a
// cover-email draft for Faizan. It never changes rows, rates or creators.

export const CUTO_REVIEW_NOTE_MAX = 2000
export const CUTO_COVER_EMAIL_MAX = 3000

function fnv1a(s: string, seed: number): string {
  let h = seed >>> 0
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}

/**
 * The content version of a shortlist: changes when a creator, a rate or the
 * total changes. A review names the version it read; a different one is
 * refused (the rows changed since). Not a security hash.
 */
export function shortlistVersion(payload: Record<string, unknown>): string {
  const ids = Array.isArray(payload.creator_lead_ids) ? payload.creator_lead_ids.map(String) : []
  const rows = Array.isArray(payload.rows)
    ? (payload.rows as Partial<ShortlistRow>[]).map((r) => [r.lead_id ?? '', r.platform ?? '', r.format ?? '', Number(r.price ?? 0), Number(r.fee ?? 0), r.currency ?? ''])
    : []
  const t = (payload.totals && typeof payload.totals === 'object' ? payload.totals : {}) as Partial<ShortlistTotals>
  const s = JSON.stringify([ids, rows, Number(t.total ?? 0), t.currency ?? ''])
  return `v${fnv1a(s, 0x811c9dc5)}${fnv1a(s, 0x01000193)}`
}

/** What blocks Cuto's text: dashes, contact details, links off infoishai.com, fee claims we never make. */
export function cutoReviewProblems(note: string, cover: string | null): string[] {
  const out: string[] = []
  for (const [label, t] of [['review_note', note], ['cover_email', cover ?? '']] as const) {
    if (!t) {continue}
    if (/[\u2013\u2014]/.test(t)) {out.push(`${label}: no em or en dashes`)}
    if (/[^\s@]+@[^\s@]+\.[a-z]{2,}/i.test(t)) {out.push(`${label}: no email addresses`)}
    if (/\+\d[\d\s().-]{7,}\d|\b\d{3}[\s.-]\d{3}[\s.-]\d{4}\b/.test(t)) {out.push(`${label}: no phone numbers`)}
    const links = t.match(/https?:\/\/[^\s)]+/gi) ?? []
    if (links.some((l) => !/^https:\/\/(www\.)?infoishai\.com(\/|$)/i.test(l))) {out.push(`${label}: links only to https://infoishai.com`)}
    if (/\bescrow\b/i.test(t) || /\bno platform fees?\b/i.test(t)) {out.push(`${label}: never "escrow" or "no platform fees"`)}
  }
  return out
}
