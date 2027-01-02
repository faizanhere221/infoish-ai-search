// Tech Creator Rate Calculator (/tools/creator-rate-calculator): pure rules.
// Aggregates real rate quotes from the Creator Database into anonymous
// buckets. A bucket shows a range only with at least MIN_CREATORS different
// creators in it, so no single creator's rate is ever shown. No YouTube API
// data goes into the numbers: audience size comes only from the followers a
// person typed in the Creator Database, region only from the audience
// countries creators told us. No imports beyond constants (tested by
// scripts/seo-check.mjs).

/** On: public, indexed, in STATIC_PAGES and on /tools. False hides it (404); RATE_CALCULATOR_PREVIEW=1 then shows it noindex. */
export const RATE_CALCULATOR_ENABLED = true

export const MIN_CREATORS = 5
/** Quotes older than this are left out. */
export const MAX_QUOTE_AGE_DAYS = 730

export const CALC_PLATFORMS = [
  { id: 'youtube', name: 'YouTube' },
  { id: 'linkedin', name: 'LinkedIn' },
  { id: 'twitter', name: 'X' },
  { id: 'tiktok', name: 'TikTok' },
  { id: 'instagram', name: 'Instagram' },
] as const
export type CalcPlatform = (typeof CALC_PLATFORMS)[number]['id']

export const CALC_FORMATS = [
  { id: 'dedicated', name: 'Dedicated video' },
  { id: 'integration', name: 'Integration (a segment in a video)' },
  { id: 'short', name: 'Short video (Short, Reel, TikTok)' },
  { id: 'post', name: 'Post' },
] as const
export type CalcFormat = (typeof CALC_FORMATS)[number]['id']

/** Formats each platform offers, and the Creator Database formats behind each. */
export const PLATFORM_FORMATS: Record<CalcPlatform, Partial<Record<CalcFormat, readonly string[]>>> = {
  youtube: { dedicated: ['dedicated_video'], integration: ['integration'], short: ['short'] },
  linkedin: { post: ['post'] },
  twitter: { post: ['post', 'thread'] },
  tiktok: { short: ['short'] },
  instagram: { short: ['short'], post: ['post'] },
}

export function calcFormatFor(platform: string, dbFormat: string): CalcFormat | null {
  const map = PLATFORM_FORMATS[platform as CalcPlatform]
  if (!map) {return null}
  for (const [f, list] of Object.entries(map) as [CalcFormat, readonly string[]][]) {
    if (list.includes(dbFormat)) {return f}
  }
  return null
}

export const SIZE_TIERS = [
  { id: 'under_10k', name: 'Under 10K', min: 0, max: 10_000 },
  { id: '10k_50k', name: '10K to 50K', min: 10_000, max: 50_000 },
  { id: '50k_100k', name: '50K to 100K', min: 50_000, max: 100_000 },
  { id: '100k_500k', name: '100K to 500K', min: 100_000, max: 500_000 },
  { id: '500k_plus', name: '500K and up', min: 500_000, max: Infinity },
] as const
export type SizeTier = (typeof SIZE_TIERS)[number]['id']

export function sizeTier(followers: number | null | undefined): SizeTier | null {
  if (typeof followers !== 'number' || !Number.isFinite(followers) || followers <= 0) {return null}
  return SIZE_TIERS.find((t) => followers >= t.min && followers < t.max)?.id ?? null
}

export const CALC_NICHES = [
  { id: 'ai', name: 'AI and machine learning', creatorsNiche: 'AI & Machine Learning', words: ['ai', 'artificial intelligence', 'machine learning', 'ml', 'llm', 'gpt', 'generative'] },
  { id: 'saas', name: 'SaaS and software', creatorsNiche: 'SaaS & Software', words: ['saas', 'software', 'productivity', 'no-code', 'no code', 'low-code'] },
  { id: 'dev_tools', name: 'Developer tools and programming', creatorsNiche: 'Developer Tools', words: ['developer', 'developers', 'development', 'programming', 'coding', 'devops', 'cloud', 'software engineering', 'open source', 'data science'] },
  { id: 'cybersecurity', name: 'Cybersecurity', creatorsNiche: 'Cybersecurity', words: ['cybersecurity', 'security', 'cyber', 'hacking', 'infosec', 'privacy'] },
  { id: 'other_tech', name: 'Other tech (gadgets, reviews, careers)', creatorsNiche: null, words: [] },
] as const
export type CalcNiche = (typeof CALC_NICHES)[number]['id']

/** The calculator niche for a lead's free-text niche; cybersecurity first, then AI, SaaS, dev tools. */
export function calcNiche(niche: string | null | undefined): CalcNiche | null {
  const t = (niche ?? '').toLowerCase().trim()
  if (!t) {return null}
  const has = (w: string) => new RegExp(`(^|[^a-z])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z]|$)`).test(t)
  for (const id of ['cybersecurity', 'ai', 'saas', 'dev_tools'] as const) {
    const n = CALC_NICHES.find((x) => x.id === id)
    if (n && n.words.some(has)) {return id}
  }
  return 'other_tech'
}

export const CALC_REGIONS = [
  { id: 'us_canada', name: 'United States and Canada', codes: ['US', 'CA'] },
  { id: 'uk_europe', name: 'UK and Europe', codes: ['GB', 'IE', 'DE', 'NL', 'FR', 'ES', 'IT', 'PT', 'BE', 'AT', 'CH', 'SE', 'NO', 'DK', 'FI', 'PL', 'CZ', 'RO', 'GR', 'HU', 'UA'] },
  { id: 'south_asia', name: 'South Asia', codes: ['IN', 'PK', 'BD', 'LK', 'NP'] },
  { id: 'asia_pacific', name: 'Asia Pacific', codes: ['AU', 'NZ', 'SG', 'JP', 'KR', 'PH', 'ID', 'MY', 'TH', 'VN', 'HK', 'TW'] },
  { id: 'other', name: 'Other regions', codes: [] },
] as const
export type CalcRegion = (typeof CALC_REGIONS)[number]['id']

/** The main audience region from Creator Database audience countries ("US 42%", "US"), largest share first. */
export function calcRegion(audienceCountries: readonly string[] | null | undefined): CalcRegion | null {
  const first = (audienceCountries ?? []).map((e) => /^([A-Za-z]{2})\b/.exec(e.trim())?.[1]?.toUpperCase()).find(Boolean)
  if (!first) {return null}
  return CALC_REGIONS.find((r) => (r.codes as readonly string[]).includes(first))?.id ?? 'other'
}

export interface RateInput {
  lead_id: string
  platform: string
  format: string
  price: number
  currency: string
  quoted_at: string | null
  created_at: string
  /** Followers on this platform from the Creator Database (typed by a person). */
  followers: number | null
  /** Creator Database audience_countries. */
  audience_countries: readonly string[]
  /** The lead's niche text (not from the YouTube API). */
  niche: string | null
}

export interface Bucket {
  key: string
  quotes: number
  creators: number
  low: number
  median: number
  high: number
}

const WILD = '*'
export const bucketKey = (platform: string, format: string, size: string, niche: string, region: string) =>
  [platform, format, size, niche, region].join('|')

/** Rounded so a range never reads as one creator's exact price. */
export function roundPrice(v: number): number {
  const step = v < 1000 ? 10 : v < 10_000 ? 50 : 100
  return Math.max(step, Math.round(v / step) * step)
}

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 1) {return sorted[0]}
  const pos = (sorted.length - 1) * q
  const lo = Math.floor(pos)
  const hi = Math.ceil(pos)
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo)
}

/**
 * Every bucket with at least MIN_CREATORS creators. Each quote counts in up
 * to four buckets: exact (size, niche, region), any region, any niche and
 * region, any size niche and region. Each creator counts once per bucket
 * (the median of their quotes there); the range is the 25th to 75th
 * percentile across creators. USD quotes from the last 2 years only.
 */
export function buildBuckets(rows: readonly RateInput[], now: Date = new Date()): Bucket[] {
  const cutoff = now.getTime() - MAX_QUOTE_AGE_DAYS * 86_400_000
  const groups = new Map<string, Map<string, number[]>>()
  const add = (key: string, lead: string, price: number) => {
    const g = groups.get(key) ?? new Map<string, number[]>()
    const list = g.get(lead) ?? []
    list.push(price)
    g.set(lead, list)
    groups.set(key, g)
  }
  for (const r of rows) {
    if (r.currency !== 'USD' || !(r.price > 0)) {continue}
    const when = Date.parse(r.quoted_at ?? r.created_at)
    if (!Number.isFinite(when) || when < cutoff) {continue}
    const format = calcFormatFor(r.platform, r.format)
    if (!format) {continue}
    const size = sizeTier(r.followers)
    const niche = calcNiche(r.niche)
    const region = calcRegion(r.audience_countries)
    add(bucketKey(r.platform, format, WILD, WILD, WILD), r.lead_id, r.price)
    if (size) {
      add(bucketKey(r.platform, format, size, WILD, WILD), r.lead_id, r.price)
      if (niche) {
        add(bucketKey(r.platform, format, size, niche, WILD), r.lead_id, r.price)
        if (region) {add(bucketKey(r.platform, format, size, niche, region), r.lead_id, r.price)}
      }
    }
  }
  const out: Bucket[] = []
  for (const [key, byLead] of groups) {
    if (byLead.size < MIN_CREATORS) {continue}
    const perCreator = [...byLead.values()].map((p) => quantile([...p].sort((a, b) => a - b), 0.5)).sort((a, b) => a - b)
    const quotes = [...byLead.values()].reduce((n, p) => n + p.length, 0)
    const low = roundPrice(quantile(perCreator, 0.25))
    const high = Math.max(low, roundPrice(quantile(perCreator, 0.75)))
    const median = Math.min(high, Math.max(low, roundPrice(quantile(perCreator, 0.5))))
    out.push({ key, quotes, creators: byLead.size, low, median, high })
  }
  return out.sort((a, b) => a.key.localeCompare(b.key))
}

export interface CalcQuery {
  platform: CalcPlatform
  format: CalcFormat
  followers: number | null
  niche: CalcNiche
  region: CalcRegion
}

export type CalcLevel = 'exact' | 'any_region' | 'any_niche' | 'any_size'

export const LEVEL_LABEL: Record<CalcLevel, string> = {
  exact: 'Your exact match',
  any_region: 'Same platform, format, size and niche, any audience region',
  any_niche: 'Same platform, format and audience size, all tech niches and regions',
  any_size: 'Same platform and format, all audience sizes, niches and regions',
}

export interface CalcResult {
  /** True when the exact bucket has enough data. */
  exact: boolean
  level: CalcLevel | null
  bucket: Bucket | null
}

/** The closest bucket with enough data, or none ("Not enough data yet"). */
export function lookupRate(buckets: readonly Bucket[], q: CalcQuery): CalcResult {
  const by = new Map(buckets.map((b) => [b.key, b]))
  const size = sizeTier(q.followers)
  const ladder: [CalcLevel, string | null][] = [
    ['exact', size ? bucketKey(q.platform, q.format, size, q.niche, q.region) : null],
    ['any_region', size ? bucketKey(q.platform, q.format, size, q.niche, WILD) : null],
    ['any_niche', size ? bucketKey(q.platform, q.format, size, WILD, WILD) : null],
    ['any_size', bucketKey(q.platform, q.format, WILD, WILD, WILD)],
  ]
  for (const [level, key] of ladder) {
    const b = key ? by.get(key) : undefined
    if (b) {return { exact: level === 'exact', level, bucket: b }}
  }
  return { exact: false, level: null, bucket: null }
}

/**
 * The note on a result that fell back to every audience size, so a small
 * account never reads a big-account range as its own.
 */
export function sizeFallbackNote(platform: CalcPlatform, level: CalcLevel | null): string | null {
  if (level !== 'any_size') {return null}
  const kind = platform === 'youtube' ? 'channel' : 'account'
  return `Based on all ${kind} sizes; ranges for your size need more data.`
}

export function formatUsd(v: number): string {
  return `$${v.toLocaleString('en-US')}`
}
