import { countryCode } from './database.ts'

// Creator vetting checklist (supabase/outreach_vetting_migration.sql, schema
// 23). Pure rules, shared by the routes, the Creator Database screens,
// scripts/outreach-check.mjs and the Agent 5 runner (the Dockerfile copies
// this file and database.ts).
//
// No score or ratio is ever built from YouTube API data (YouTube's
// derived-metrics policy). A check records what the creator's own analytics
// show; the verdict comes from the fixed rules below, mirrored by the
// generated column creator_vetting.verdict: change both.

export const VETTING_SOURCES = ['studio_screenshot', 'creator_pdf', 'manual'] as const
export type VettingSource = (typeof VETTING_SOURCES)[number]
export const VETTING_SOURCE_LABELS: Record<VettingSource, string> = {
  studio_screenshot: 'YouTube Studio screenshot',
  creator_pdf: 'PDF from the creator',
  manual: 'Manual entry',
}

export const VETTING_PERIODS = ['28d', '90d'] as const
export type VettingPeriod = (typeof VETTING_PERIODS)[number]
export const VETTING_PERIOD_LABELS: Record<VettingPeriod, string> = { '28d': 'Last 28 days', '90d': 'Last 90 days' }

export type VettingVerdict = 'green' | 'amber' | 'red'
// What a creator's vetting stands at today: a verdict, or no valid check.
export type VettingStatus = VettingVerdict | 'expired' | 'none'

export const VETTING_VALID_DAYS = 90
export const VETTING_ADS_AMBER = 10
export const VETTING_ADS_RED = 20
export const VETTING_TARGET_RED = 40
export const VETTING_TARGET_AMBER = 60

// US + UK + CA + AU + the 27 EU member states.
export const EU_COUNTRY_CODES = [
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL',
  'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE',
] as const
export const TARGET_COUNTRY_CODES: ReadonlySet<string> = new Set(['US', 'GB', 'CA', 'AU', ...EU_COUNTRY_CODES])

export interface VettingCountry {
  country: string // ISO code, or the text as written when it is not one country
  pct: number
}

export interface VettingAttachment {
  label: string
  url: string | null
}

export interface VettingRow {
  id: string
  lead_id: string
  checked_at: string // YYYY-MM-DD
  checked_by: string | null
  source: VettingSource
  period: VettingPeriod
  ads_share_pct: number | string
  target_country_share_pct: number | string
  top_countries: VettingCountry[]
  presenter_real: boolean | null
  notes: string | null
  attachments: VettingAttachment[]
  approval_id: string | null
  verdict: VettingVerdict
  expires_on: string // YYYY-MM-DD
  created_at: string
}

// The fixed rules. Red first, then amber, else green. A presenter checked
// and found not real is red whatever the numbers; not checked (null or
// left out) changes nothing. Mirrored by creator_vetting.verdict
// (supabase/outreach_vetting_presenter_migration.sql).
export function vettingVerdict(adsSharePct: number, targetCountrySharePct: number, presenterReal: boolean | null = null): VettingVerdict {
  if (presenterReal === false || adsSharePct > VETTING_ADS_RED || targetCountrySharePct < VETTING_TARGET_RED) {return 'red'}
  if (adsSharePct >= VETTING_ADS_AMBER || targetCountrySharePct <= VETTING_TARGET_AMBER) {return 'amber'}
  return 'green'
}

const pctText = (n: number) => `${Number(n.toFixed(1))}%`

// Why a check is amber or red, one line per rule it hit. Empty for green.
export function vettingReasons(adsSharePct: number, targetCountrySharePct: number, presenterReal: boolean | null = null): string[] {
  const out: string[] = []
  if (presenterReal === false) {out.push('Presenter not real')}
  if (adsSharePct > VETTING_ADS_RED) {out.push(`Ads traffic ${pctText(adsSharePct)} (over ${VETTING_ADS_RED}%)`)}
  else if (adsSharePct >= VETTING_ADS_AMBER) {out.push(`Ads traffic ${pctText(adsSharePct)} (${VETTING_ADS_AMBER} to ${VETTING_ADS_RED}%)`)}
  if (targetCountrySharePct < VETTING_TARGET_RED) {out.push(`Target countries ${pctText(targetCountrySharePct)} (under ${VETTING_TARGET_RED}%)`)}
  else if (targetCountrySharePct <= VETTING_TARGET_AMBER) {out.push(`Target countries ${pctText(targetCountrySharePct)} (${VETTING_TARGET_RED} to ${VETTING_TARGET_AMBER}%)`)}
  return out
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

// Mirrors the generated column expires_on (checked_at + 90).
export function vettingExpiresOn(checkedAt: string): string {
  return addDays(checkedAt, VETTING_VALID_DAYS)
}

// Valid on `today` (Karachi YYYY-MM-DD) until the day before expires_on.
export function isVettingValid(row: { checked_at: string; expires_on?: string | null }, today: string): boolean {
  return today < (row.expires_on || vettingExpiresOn(row.checked_at))
}

// The check that counts: the latest by checked_at (then created_at). An
// older valid check never outranks a newer one, even a red one.
export function latestVetting<T extends { checked_at: string; created_at: string }>(rows: T[]): T | null {
  let best: T | null = null
  for (const r of rows) {
    if (!best || r.checked_at > best.checked_at || (r.checked_at === best.checked_at && r.created_at > best.created_at)) {best = r}
  }
  return best
}

export interface VettingSummary {
  status: VettingStatus
  verdict: VettingVerdict | null // the latest check's verdict, valid or not
  checked_at: string | null
  expires_on: string | null
  reasons: string[]
}

export function vettingSummary(rows: (Pick<VettingRow, 'checked_at' | 'created_at' | 'expires_on' | 'ads_share_pct' | 'target_country_share_pct'> & { presenter_real?: boolean | null })[], today: string): VettingSummary {
  const latest = latestVetting(rows)
  if (!latest) {return { status: 'none', verdict: null, checked_at: null, expires_on: null, reasons: [] }}
  const ads = Number(latest.ads_share_pct)
  const target = Number(latest.target_country_share_pct)
  const presenter = latest.presenter_real ?? null
  const verdict = vettingVerdict(ads, target, presenter)
  return {
    status: isVettingValid(latest, today) ? verdict : 'expired',
    verdict,
    checked_at: latest.checked_at,
    expires_on: latest.expires_on || vettingExpiresOn(latest.checked_at),
    reasons: vettingReasons(ads, target, presenter),
  }
}

// Shortlists take only a green or amber check from the last 90 days.
export function shortlistEligible(status: VettingStatus): boolean {
  return status === 'green' || status === 'amber'
}

export const VETTING_STATUS_LABELS: Record<VettingStatus, string> = {
  green: 'Green', amber: 'Amber', red: 'Red', expired: 'Expired', none: 'Not vetted',
}

// Why a creator is left out of a shortlist.
export function shortlistExclusionText(s: VettingSummary): string {
  if (s.status === 'red') {return `red check on ${s.checked_at}: ${s.reasons.join(', ')}`}
  if (s.status === 'expired') {return `last check ${s.checked_at} is older than ${VETTING_VALID_DAYS} days`}
  return 'no vetting check yet'
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

// The only vetting line a brand or a public page ever sees. Never the
// verdict, the numbers or the reasons.
export function verifiedLine(checkedAt: string): string {
  const [y, m, d] = checkedAt.split('-').map(Number)
  return `Audience and traffic verified on ${d} ${MONTHS[m - 1] ?? ''} ${y}`
}

// Share of views from the target countries, from the countries shown.
export function targetShareFromCountries(countries: VettingCountry[]): number {
  const sum = countries.filter((c) => TARGET_COUNTRY_CODES.has(c.country)).reduce((n, c) => n + c.pct, 0)
  return Math.min(100, Math.round(sum * 100) / 100)
}

// ─── Validation ──────────────────────────────────────────────────────────────

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

function pctValue(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v.trim().replace(/%$/, '')) : NaN
  return Number.isFinite(n) && n >= 0 && n <= 100 ? Math.round(n * 100) / 100 : null
}

export const VETTING_MAX_COUNTRIES = 15
export const VETTING_MAX_ATTACHMENTS = 10

// Validates a new check. target_country_share_pct may be left empty when
// top_countries has percentages: it is then the sum of the target countries
// shown. Every unknown key is an error.
export function validateVetting(input: unknown, today: string): { values: Record<string, unknown>; errors: Record<string, string> } {
  const errors: Record<string, string> = {}
  const values: Record<string, unknown> = {}
  if (!isObj(input)) {return { values, errors: { vetting: 'Send the check as an object' } }}
  const known = new Set(['checked_at', 'source', 'period', 'ads_share_pct', 'target_country_share_pct', 'top_countries', 'presenter_real', 'notes', 'attachments'])
  for (const k of Object.keys(input)) {if (!known.has(k)) {errors[k] = 'Unknown field'}}

  const checked = typeof input.checked_at === 'string' ? input.checked_at.trim() : ''
  if (!/^\d{4}-\d{2}-\d{2}$/.test(checked) || Number.isNaN(Date.parse(`${checked}T00:00:00Z`))) {errors.checked_at = 'Enter the date of the numbers (YYYY-MM-DD)'}
  else if (checked > today) {errors.checked_at = 'The date is in the future. Use today or an earlier day'}
  else {values.checked_at = checked}

  if (!(VETTING_SOURCES as readonly unknown[]).includes(input.source)) {errors.source = `Pick a source: ${VETTING_SOURCES.join(', ')}`}
  else {values.source = input.source}
  if (!(VETTING_PERIODS as readonly unknown[]).includes(input.period)) {errors.period = 'Pick 28d or 90d'}
  else {values.period = input.period}

  const ads = pctValue(input.ads_share_pct)
  if (ads === null) {errors.ads_share_pct = 'Enter the YouTube advertising traffic share, 0 to 100'}
  else {values.ads_share_pct = ads}

  const countries: VettingCountry[] = []
  const rawCountries = input.top_countries === undefined || input.top_countries === null ? [] : input.top_countries
  if (!Array.isArray(rawCountries) || rawCountries.length > VETTING_MAX_COUNTRIES) {
    errors.top_countries = `Up to ${VETTING_MAX_COUNTRIES} countries`
  } else {
    for (const [i, c] of rawCountries.entries()) {
      const name = isObj(c) && typeof c.country === 'string' ? c.country.trim() : ''
      const pct = isObj(c) ? pctValue(c.pct) : null
      if (!name || name.length > 60 || pct === null) {errors.top_countries = `Country ${i + 1}: a country and a % from 0 to 100`; break}
      countries.push({ country: countryCode(name) ?? name, pct })
    }
    if (!errors.top_countries) {
      if (countries.reduce((n, c) => n + c.pct, 0) > 100.5) {errors.top_countries = 'The countries add up to more than 100%'}
      else {values.top_countries = countries.sort((a, b) => b.pct - a.pct)}
    }
  }

  const emptyTarget = input.target_country_share_pct === undefined || input.target_country_share_pct === null || input.target_country_share_pct === ''
  if (emptyTarget) {
    if (countries.length > 0 && !errors.top_countries) {values.target_country_share_pct = targetShareFromCountries(countries)}
    else if (!errors.top_countries) {errors.target_country_share_pct = 'Enter the US + UK + CA + EU + AU share, or the top countries'}
  } else {
    const t = pctValue(input.target_country_share_pct)
    if (t === null) {errors.target_country_share_pct = 'Enter a share from 0 to 100'}
    else {values.target_country_share_pct = t}
  }

  if (input.presenter_real === undefined || input.presenter_real === null || input.presenter_real === '') {values.presenter_real = null}
  else if (typeof input.presenter_real === 'boolean') {values.presenter_real = input.presenter_real}
  else {errors.presenter_real = 'Yes, no or not checked'}

  if (input.notes === undefined || input.notes === null || input.notes === '') {values.notes = null}
  else if (typeof input.notes !== 'string' || input.notes.length > 2000) {errors.notes = 'Notes: up to 2,000 characters'}
  else {values.notes = input.notes.trim() || null}

  const rawAtt = input.attachments === undefined || input.attachments === null ? [] : input.attachments
  const attachments: VettingAttachment[] = []
  if (!Array.isArray(rawAtt) || rawAtt.length > VETTING_MAX_ATTACHMENTS) {
    errors.attachments = `Up to ${VETTING_MAX_ATTACHMENTS} attachments`
  } else {
    for (const [i, a] of rawAtt.entries()) {
      const label = isObj(a) && typeof a.label === 'string' ? a.label.trim() : ''
      const urlIn = isObj(a) && typeof a.url === 'string' ? a.url.trim() : ''
      let url: string | null = null
      if (urlIn) {
        try {
          const u = new URL(urlIn)
          if (u.protocol === 'https:' && u.hostname.includes('.') && urlIn.length <= 1000) {url = u.toString()}
        } catch { /* refused below */ }
        if (!url) {errors.attachments = `Attachment ${i + 1}: only https links`; break}
      }
      if (!label || label.length > 200) {errors.attachments = `Attachment ${i + 1}: a name up to 200 characters`; break}
      attachments.push({ label, url })
    }
    if (!errors.attachments) {values.attachments = attachments}
  }
  return { values, errors }
}

// ─── Agent 5 prefill ─────────────────────────────────────────────────────────

// What the extract step reads off an analytics screenshot or PDF.
export interface ExtractedVetting {
  shown: boolean
  source: 'studio_screenshot' | 'creator_pdf' | null
  period: VettingPeriod | null
  ads_share_pct: number | null
  top_countries: { country: string; pct: number }[]
  date_shown: string | null // YYYY-MM-DD, the end of the period shown, when visible
  attachment_names: string[]
}

// The `vetting` part of a database_update proposal, or null when the media
// does not show both numbers the rules need. presenter_real stays for the
// person to judge. Validated like a manual entry.
export function vettingPrefill(ex: ExtractedVetting | null | undefined, received: string, today: string): Record<string, unknown> | null {
  if (!ex || !ex.shown || !ex.period || ex.ads_share_pct === null || ex.top_countries.length === 0) {return null}
  const date = ex.date_shown && /^\d{4}-\d{2}-\d{2}$/.test(ex.date_shown) && ex.date_shown <= today ? ex.date_shown : received <= today ? received : today
  const input = {
    checked_at: date,
    source: ex.source ?? 'studio_screenshot',
    period: ex.period,
    ads_share_pct: ex.ads_share_pct,
    top_countries: ex.top_countries.slice(0, VETTING_MAX_COUNTRIES),
    notes: `Read by Agent 5 from the creator's analytics. Target share is the sum of the ${Math.min(ex.top_countries.length, VETTING_MAX_COUNTRIES)} countries shown.`,
    attachments: ex.attachment_names.slice(0, VETTING_MAX_ATTACHMENTS).map((n) => ({ label: n.slice(0, 200), url: null })),
  }
  const { values, errors } = validateVetting(input, today)
  return Object.keys(errors).length === 0 ? values : null
}
