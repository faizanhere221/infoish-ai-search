// Brand signals, brand sightings and the "top brands to contact" list. Pure
// rules, no imports, tested by scripts/outreach-check.mjs (schema 25,
// supabase/outreach_brand_signals_migration.sql).
//
// A signal is one sourced fact: a public https source URL and the date it was
// seen, always. Nothing here guesses a signal or derives one from YouTube API
// data. sponsors_creators comes only from a sighting: a person (or Cuto)
// recorded a brand paying a creator from the public video or post itself.
// Scores, the personal-domain list and URL normalisation are mirrored in SQL
// (outreach_brand_signal_points(), outreach_personal_email_domain(),
// outreach_norm_content_url()): change both.

export const SIGNAL_KINDS = ['sponsors_creators', 'competitor_of', 'funding', 'ai_saas_fit', 'yc', 'launch'] as const
export type SignalKind = (typeof SIGNAL_KINDS)[number]

/** Kinds a person adds directly. sponsors_creators only comes with a sighting. */
export const MANUAL_SIGNAL_KINDS = ['competitor_of', 'funding', 'ai_saas_fit', 'yc', 'launch'] as const
export type ManualSignalKind = (typeof MANUAL_SIGNAL_KINDS)[number]

export const SIGNAL_KIND_LABELS: Record<SignalKind, string> = {
  sponsors_creators: 'Sponsors creators',
  competitor_of: 'Competitor of a brand we work with',
  funding: 'Raised money recently',
  ai_saas_fit: 'AI / SaaS fit',
  yc: 'Y Combinator company',
  launch: 'Product launch',
}

/** Points while the signal is younger than `days` (null: no expiry). Mirrors outreach_brand_signal_points(). */
export const SIGNAL_WEIGHTS: Record<SignalKind, { points: number; days: number | null }> = {
  sponsors_creators: { points: 40, days: 180 },
  competitor_of: { points: 25, days: 365 },
  funding: { points: 20, days: 180 },
  ai_saas_fit: { points: 15, days: 365 },
  yc: { points: 10, days: null },
  // First-line material for the brand email (step 3), not a reason to email.
  launch: { points: 0, days: null },
}

export const FIT_CATEGORIES = ['ai', 'saas', 'devtool', 'security', 'data', 'productivity'] as const
export const FIT_CATEGORY_LABELS: Record<(typeof FIT_CATEGORIES)[number], string> = {
  ai: 'AI product', saas: 'SaaS', devtool: 'Developer tool', security: 'Security', data: 'Data / analytics', productivity: 'Productivity',
}

export const EVIDENCE_TYPES = ['yt_paid_label', 'ad_hashtag', 'sponsored_by', 'sponsor_link', 'creator_code', 'paid_partnership'] as const
export type EvidenceType = (typeof EVIDENCE_TYPES)[number]
export const EVIDENCE_LABELS: Record<EvidenceType, string> = {
  yt_paid_label: 'YouTube "Includes paid promotion" label',
  ad_hashtag: '#ad or #sponsored in the description',
  sponsored_by: '"Sponsored by" in the video or description',
  sponsor_link: 'Sponsor link in the description',
  creator_code: 'Creator discount code',
  paid_partnership: '"Paid partnership" label',
}

export const SIGHTING_PLATFORMS = ['youtube', 'instagram', 'tiktok', 'twitter', 'linkedin', 'other'] as const
export type SightingPlatform = (typeof SIGHTING_PLATFORMS)[number]

export const SIGNAL_LISTS = ['apollo', 'yc', 'sponsor', 'cuto', 'manual'] as const
export const TOP_DEFAULT = 30
export const TOP_MAX = 100
export const TOP_VIEWS = ['ready', 'needs_contacts', 'all'] as const
export type TopView = (typeof TOP_VIEWS)[number]
export const EVIDENCE_MAX = 500
export const SIGHTINGS_PER_REQUEST = 50
// New brands one agent key (Cuto) may add through sightings per Karachi day
// (outreach_brand_sighting_add(p_max_new_brands), schema 26). People: no cap.
export const SIGHTING_NEW_BRANDS_PER_DAY = 20
// Source of a brand Cuto's sighting added (still the sponsor list).
export const BRAND_SOURCE_CUTO = 'sponsor_brands_sighting_cuto'
export function addedByCuto(source: unknown): boolean {
  return typeof source === 'string' && source.trim().toLowerCase() === BRAND_SOURCE_CUTO
}
export const SIGNALS_PER_REQUEST = 200

// ─── Dates ───────────────────────────────────────────────────────────────────

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

function isDate(v: unknown): v is string {
  if (typeof v !== 'string' || !DATE_RE.test(v)) {return false}
  const t = Date.parse(`${v}T00:00:00Z`)
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === v
}

function dayDiff(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000)
}

/** Points for one signal on `today`, dated by event_on (funding / launch) or seen_on. */
export function signalPoints(kind: SignalKind, dated: string, today: string): number {
  const w = SIGNAL_WEIGHTS[kind]
  if (!w) {return 0}
  if (w.days !== null && dayDiff(dated, today) >= w.days) {return 0}
  return w.points
}

// ─── URLs and domains ────────────────────────────────────────────────────────

/** Mirrors outreach_personal_email_domain(). Takes a domain or a whole email address. */
export const PERSONAL_EMAIL_DOMAIN = /^(gmail\.com|googlemail\.com|msn\.com|icloud\.com|me\.com|aol\.com|qq\.com|163\.com|proton\.me|protonmail\.com|protonmail\.ch|(yahoo|hotmail|outlook|live)\.[a-z]{2,}(\.[a-z]{2,})?)$/

export function isPersonalEmailDomain(domainOrEmail: string | null | undefined): boolean {
  const s = String(domainOrEmail ?? '').trim().toLowerCase()
  const domain = s.includes('@') ? s.slice(s.lastIndexOf('@') + 1) : s
  return PERSONAL_EMAIL_DOMAIN.test(domain)
}

/** Mirrors outreach_norm_content_url(). */
export function normContentUrl(url: string | null | undefined): string | null {
  const v = String(url ?? '').trim().replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, '')
  if (!v) {return null}
  const head = v.replace(/[/?#].*$/, '')
  const host = head.split(':')[0].toLowerCase().replace(/^(www\.|m\.)/, '')
  const rest = v.slice(head.length)
  const path = rest.replace(/[?#].*$/, '').replace(/\/+$/, '')
  if (host === 'youtu.be') {return `youtube.com/watch?v=${path.replace(/^\//, '')}`}
  if (host === 'youtube.com' && path === '/watch') {
    const id = /[?&]v=([A-Za-z0-9_-]+)/.exec(rest)?.[1]
    if (id) {return `youtube.com/watch?v=${id}`}
  }
  return host + path
}

/** Mirrors outreach_norm_domain() (outreach_migration.sql): host of the URL, lower case, no www or port. */
export function normDomain(v: string | null | undefined): string | null {
  const s = String(v ?? '').trim().toLowerCase()
    .replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/^www\./, '').replace(/[?#].*$/, '').replace(/\/+$/, '')
  const host = s.split('/')[0].replace(/:[0-9]+$/, '')
  return host || null
}

/** An https URL with a real host (a dot in it). */
export function isHttpsUrl(v: unknown): v is string {
  if (typeof v !== 'string' || v.length > 1000 || /\s/.test(v.trim())) {return false}
  try {
    const u = new URL(v.trim())
    return u.protocol === 'https:' && u.hostname.includes('.') && !u.username && !u.password
  } catch {
    return false
  }
}

export function platformFromUrl(url: string): SightingPlatform {
  const host = normDomain(url) ?? ''
  if (/(^|\.)youtube\.com$|^youtu\.be$/.test(host)) {return 'youtube'}
  if (/(^|\.)instagram\.com$/.test(host)) {return 'instagram'}
  if (/(^|\.)tiktok\.com$/.test(host)) {return 'tiktok'}
  if (/(^|\.)(x|twitter)\.com$/.test(host)) {return 'twitter'}
  if (/(^|\.)linkedin\.com$/.test(host)) {return 'linkedin'}
  return 'other'
}

// ─── Validation ──────────────────────────────────────────────────────────────

export interface SignalValues {
  kind: ManualSignalKind
  source_url: string
  seen_on: string
  event_on: string | null
  evidence: string
  detail: Record<string, string>
}

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')

/** One signal from a person or Cuto. Errors by field, values only when none. */
export function validateSignal(input: unknown, today: string): { values: SignalValues | null; errors: Record<string, string> } {
  const errors: Record<string, string> = {}
  const p = (input && typeof input === 'object' && !Array.isArray(input) ? input : {}) as Record<string, unknown>
  const kind = p.kind as ManualSignalKind
  if (!(MANUAL_SIGNAL_KINDS as readonly string[]).includes(String(p.kind))) {
    errors.kind = p.kind === 'sponsors_creators' ? 'Sponsors creators comes from a sighting: add the sighting instead.' : 'Pick a signal type.'
  }
  const source = text(p.source_url)
  if (!isHttpsUrl(source)) {errors.source_url = 'Add the public https page the fact comes from.'}
  const seen = text(p.seen_on)
  if (!isDate(seen)) {errors.seen_on = 'Add the date you read the page (YYYY-MM-DD).'}
  else if (seen > today) {errors.seen_on = 'The date is in the future.'}
  const eventRaw = text(p.event_on)
  const event = eventRaw || null
  if (event !== null && !isDate(event)) {errors.event_on = 'Use YYYY-MM-DD.'}
  else if (event !== null && isDate(seen) && event > seen) {errors.event_on = 'The announcement date is after the day you read it.'}
  if ((kind === 'funding' || kind === 'launch') && event === null && !errors.event_on) {
    errors.event_on = kind === 'funding' ? 'Add the date the raise was announced, as the page gives it.' : 'Add the launch date, as the page gives it.'
  }
  const evidence = text(p.evidence)
  if (!evidence) {errors.evidence = 'Write what the page says, in a few words.'}
  else if (evidence.length > EVIDENCE_MAX) {errors.evidence = `At most ${EVIDENCE_MAX} characters.`}

  const d = (p.detail && typeof p.detail === 'object' && !Array.isArray(p.detail) ? p.detail : {}) as Record<string, unknown>
  const detail: Record<string, string> = {}
  if (kind === 'competitor_of') {
    const other = text(d.competitor_of)
    if (!/^B-\d+$/.test(other)) {errors['detail.competitor_of'] = 'Pick the brand we work with (B-0123).'}
    else {detail.competitor_of = other}
  } else if (kind === 'ai_saas_fit') {
    const cat = text(d.category)
    if (!(FIT_CATEGORIES as readonly string[]).includes(cat)) {errors['detail.category'] = 'Pick what the product is.'}
    else {detail.category = cat}
  } else if (kind === 'funding') {
    const round = text(d.round)
    if (round.length > 60) {errors['detail.round'] = 'At most 60 characters.'}
    else if (round) {detail.round = round}
    const amount = text(d.amount)
    if (amount.length > 40) {errors['detail.amount'] = 'At most 40 characters.'}
    else if (amount) {detail.amount = amount}
  } else if (kind === 'launch') {
    const product = text(d.product)
    if (product.length > 120) {errors['detail.product'] = 'At most 120 characters.'}
    else if (product) {detail.product = product}
  } else if (kind === 'yc') {
    if (isHttpsUrl(source) && !/^(www\.)?ycombinator\.com\/companies\/[^/]+/.test(normContentUrl(source) ?? '')) {
      errors.source_url = 'Use the company page in the Y Combinator directory (ycombinator.com/companies/...).'
    }
    const batch = text(d.batch).toUpperCase()
    if (batch && !/^[WSFXP]\d{2}$/.test(batch)) {errors['detail.batch'] = 'Batch like W24 or S23.'}
    else if (batch) {detail.batch = batch}
  }

  if (Object.keys(errors).length > 0) {return { values: null, errors }}
  return { values: { kind, source_url: source, seen_on: seen, event_on: event, evidence, detail }, errors }
}

export interface SightingValues {
  brand_lead_id: string | null
  brand_name: string
  brand_domain: string | null
  creator_lead_id: string
  content_url: string
  platform: SightingPlatform
  seen_on: string
  evidence_type: EvidenceType
  note: string | null
}

/** One sighting: the brand (lead id, or name + domain), the creator lead, the public page, the date seen, the evidence. */
export function validateSighting(input: unknown, today: string): { values: SightingValues | null; errors: Record<string, string> } {
  const errors: Record<string, string> = {}
  const p = (input && typeof input === 'object' && !Array.isArray(input) ? input : {}) as Record<string, unknown>
  const leadId = text(p.brand_lead_id) || null
  if (leadId !== null && !/^B-\d+$/.test(leadId)) {errors.brand_lead_id = 'Brand lead id like B-0123.'}
  const name = text(p.brand_name)
  if (!name) {errors.brand_name = 'Add the brand name as the video or post shows it.'}
  else if (name.length > 255) {errors.brand_name = 'At most 255 characters.'}
  const domain = normDomain(text(p.brand_domain))
  if (leadId === null && (!domain || !domain.includes('.'))) {errors.brand_domain = "Add the brand's website domain (example.com)."}
  if (domain && (!domain.includes('.') || /[^a-z0-9.-]/.test(domain))) {errors.brand_domain = 'Domain like example.com.'}
  const creator = text(p.creator_lead_id)
  if (!/^C-\d+$/.test(creator)) {errors.creator_lead_id = 'The creator lead (C-0123). Add the creator first if it is new.'}
  const url = text(p.content_url)
  if (!isHttpsUrl(url)) {errors.content_url = 'Add the https link of the video or post you checked.'}
  const seen = text(p.seen_on)
  if (!isDate(seen)) {errors.seen_on = 'Add the date you checked the page (YYYY-MM-DD).'}
  else if (seen > today) {errors.seen_on = 'The date is in the future.'}
  const ev = text(p.evidence_type) as EvidenceType
  if (!(EVIDENCE_TYPES as readonly string[]).includes(ev)) {errors.evidence_type = 'Pick what the page shows.'}
  const note = text(p.note)
  if (note.length > EVIDENCE_MAX) {errors.note = `At most ${EVIDENCE_MAX} characters.`}

  if (Object.keys(errors).length > 0) {return { values: null, errors }}
  return {
    values: {
      brand_lead_id: leadId, brand_name: name, brand_domain: domain, creator_lead_id: creator, content_url: url,
      platform: platformFromUrl(url), seen_on: seen, evidence_type: ev, note: note || null,
    },
    errors,
  }
}

// ─── Score and reasons ───────────────────────────────────────────────────────

export interface SignalRow {
  id: string
  lead_id: string
  kind: SignalKind
  source_url: string
  seen_on: string
  event_on: string | null
  evidence: string
  detail: Record<string, unknown> | null
  sighting_id: string | null
  added_via: string
  added_by: string | null
  created_at: string
  removed_at?: string | null
}

export interface SignalReason {
  kind: SignalKind
  points: number
  text: string
  source_url: string
  dated: string
  count: number // signals of this kind (sightings for sponsors_creators)
}

export const signalDate = (s: Pick<SignalRow, 'event_on' | 'seen_on'>): string => s.event_on ?? s.seen_on

/** Each kind counts once (its best row); removed rows never count. Mirrors outreach_brand_top(). */
export function brandScore(signals: SignalRow[], today: string): { score: number; reasons: SignalReason[] } {
  const byKind = new Map<SignalKind, SignalRow[]>()
  for (const s of signals) {
    if (s.removed_at) {continue}
    byKind.set(s.kind, [...(byKind.get(s.kind) ?? []), s])
  }
  const reasons: SignalReason[] = []
  for (const [kind, rows] of byKind) {
    // The best row: most points, then the newest.
    const best = [...rows].sort((a, b) => signalPoints(kind, signalDate(b), today) - signalPoints(kind, signalDate(a), today)
      || signalDate(b).localeCompare(signalDate(a)))[0]
    const points = signalPoints(kind, signalDate(best), today)
    reasons.push({ kind, points, text: reasonText(kind, best, rows.length), source_url: best.source_url, dated: signalDate(best), count: rows.length })
  }
  reasons.sort((a, b) => b.points - a.points || a.kind.localeCompare(b.kind))
  return { score: reasons.reduce((n, r) => n + r.points, 0), reasons }
}

function reasonText(kind: SignalKind, s: SignalRow, count: number): string {
  const d = (s.detail ?? {}) as Record<string, unknown>
  switch (kind) {
    case 'sponsors_creators':
      return `Sponsors creators: ${count} ${count === 1 ? 'sighting' : 'sightings'}, latest ${s.seen_on}`
    case 'competitor_of':
      return `Competitor of ${typeof d.competitor_of === 'string' ? d.competitor_of : 'a brand we work with'}`
    case 'funding':
      return `Raised money${typeof d.round === 'string' ? ` (${d.round}${typeof d.amount === 'string' ? `, ${d.amount}` : ''})` : ''}, announced ${signalDate(s)}`
    case 'ai_saas_fit':
      return `Fit: ${FIT_CATEGORY_LABELS[d.category as keyof typeof FIT_CATEGORY_LABELS] ?? 'AI / SaaS'}`
    case 'yc':
      return `Y Combinator${typeof d.batch === 'string' ? ` ${d.batch}` : ''}`
    case 'launch':
      return `Launched${typeof d.product === 'string' ? ` ${d.product}` : ''} on ${signalDate(s)}`
  }
}

/** One line for a list or the briefing: the scoring reasons, best first. */
export function reasonLine(reasons: SignalReason[]): string {
  return reasons.filter((r) => r.points > 0).map((r) => r.text).join('; ') || 'No current signal'
}

// ─── YC directory backfill (scripts/yc-backfill.mjs) ─────────────────────────

/** The YC directory slug from a CRM company name: "(YC W26)" dropped, lower case, runs of other characters as one dash. */
export function ycSlug(company: string | null | undefined): string | null {
  const s = String(company ?? '')
    // "(YC W24)", "(Y Combinator P25)", "(W24)": the batch, not the name.
    .replace(/\(\s*(?:YC|Y\s*Combinator)\b[^)]*\)/gi, '').replace(/\(\s*[WSFXP]\d{2}\s*\)/g, '').trim().toLowerCase()
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  return s || null
}

/**
 * Slugs to try for a YC page: the company name's, then the brand domain's
 * first label (bolna.ai -> bolna-ai is not tried; acme.com -> acme). Any
 * page found still has to list the brand's own website (domainsMatch()).
 */
export function ycSlugCandidates(company: string | null | undefined, domain: string | null | undefined): string[] {
  const out: string[] = []
  const add = (v: string | null) => { if (v && !out.includes(v)) {out.push(v)} }
  add(ycSlug(company))
  const d = normDomain(domain)
  if (d) {
    const label = d.split('.')[0]
    add(ycSlug(label))
    // usebolna.com / getacme.com / tryacme.ai: the name without the prefix.
    const bare = label.replace(/^(use|get|try|with|join|hey|go)-?(?=[a-z0-9]{3,})/, '')
    if (bare !== label) {add(ycSlug(bare))}
  }
  return out.slice(0, 3)
}

const SHARED_SITE_HOSTS = ['vercel.app', 'netlify.app', 'github.io', 'herokuapp.com', 'notion.site', 'webflow.io', 'framer.website', 'framer.ai', 'carrd.co', 'super.site', 'wixsite.com', 'pages.dev', 'onrender.com', 'fly.dev', 'replit.app']

/** The same site: equal hosts, or one a subdomain of the other (app.acme.com and acme.com). */
export function domainsMatch(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = normDomain(a)
  const y = normDomain(b)
  if (!x || !y || !x.includes('.') || !y.includes('.')) {return false}
  if (x === y) {return true}
  // On a shared host (acme.vercel.app) only the exact host is the same site.
  if (SHARED_SITE_HOSTS.some((h) => x === h || y === h || x.endsWith(`.${h}`) || y.endsWith(`.${h}`))) {return false}
  return x.endsWith(`.${y}`) || y.endsWith(`.${x}`)
}

export const YC_COMPANY_URL = 'https://www.ycombinator.com/companies/'
