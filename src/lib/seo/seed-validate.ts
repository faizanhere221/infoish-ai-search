// Seed validation (v4.1 section 8): a seed is checked before it reaches
// Faizan and again before approval. Format 2 is docs/seo-seed-format.md.
// Pure (scripts/seo-check.mjs tests it); the link check that fetches each
// source is in seed-propose.ts.

import { NEW_PAGES_PER_WEEK, PAGE_COOLDOWN_DAYS, TIER1_PER_WEEK, WEB_SEARCH_PER_MONTH } from './limits.ts'
import { parseAnnotation, parseSeed, seedSections, type ParsedSeed, type SeedCluster } from './seed.ts'
import { pricingDrift } from './technical.ts'
import { injectionLines } from './untrusted.ts'
import { sourcesTableHasGap } from './seed-repair.ts'

export const SEED_FORMAT = 2

/** The sections a seed may have (matched by the start of the "## " heading). */
export const SEED_SECTIONS = [
  'goal', 'competitors', 'keyword clusters', 'sources', 'exclusions', 'internal links',
  'data sources', 'change tiers', 'content rules', 'measurement', 'first 30-day priorities', 'priorities',
] as const
/** Sections every format 2 seed has. */
export const REQUIRED_SECTIONS = ['goal', 'competitors', 'keyword clusters', 'sources', 'exclusions', 'internal links'] as const

/** Search intents (seo_url_inventory.intent without 'unknown'). */
export const SEED_INTENTS = ['informational', 'commercial', 'transactional', 'navigational'] as const
/** Page types a cluster may target. */
export const SEED_PAGE_TYPES = ['landing', 'programmatic', 'guide', 'comparison', 'template', 'tool', 'data_page', 'blog_post', 'explainer'] as const
const ANNOTATION_KEYS = ['intent', 'page', 'sources']

/**
 * Hosts to avoid as sources: their pages block automated checks (they
 * answer 404 to the link check) and move often. Use the publisher's own blog
 * or news page instead (blog.youtube, blog.google, business.google.com).
 * A source on one of them is a warning, never an error.
 */
export const PREFER_OTHER_SOURCE_HOSTS = ['support.google.com'] as const

export function preferOtherHost(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./, '')
    return PREFER_OTHER_SOURCE_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))
  } catch {
    return false
  }
}

/** Claims no seed may ask for (outside "Content rules", which says what never to write). */
const BANNED_CLAIMS: [RegExp, string][] = [
  [/\bguarantee(d|s)?\b/i, 'guarantees'],
  [/#\s?1\b|\bnumber one\b|\brank(s|ed)? first\b/i, 'number-one claims'],
  [/\brisk[- ]free\b/i, 'risk-free claims'],
  [/\bescrow\b/i, 'escrow'],
  [/\bstripe\b/i, 'Stripe payouts'],
  [/\bwe (hold|protect|keep) (your |the )?(funds|money|payments)\b/i, 'holding money'],
  [/\bfake (reviews?|testimonials?)\b|\binvent(ed)? (stats|numbers|testimonials)\b/i, 'invented proof'],
]

export interface SeedSource {
  id: string
  url: string
  retrieved: string
  title: string
  excerpt: string
}

export interface SeedValidation {
  ok: boolean
  format: number | null
  errors: string[]
  warnings: string[]
  review_by: string | null
  sources: SeedSource[]
  parsed: ParsedSeed
}

const ISO = /^\d{4}-\d{2}-\d{2}$/
const DAY = 86_400_000
const dayOf = (iso: string) => Date.parse(`${iso}T00:00:00Z`)

function parseSources(lines: { text: string; n: number }[], errors: string[]): SeedSource[] {
  const out: SeedSource[] = []
  for (const { text, n } of lines) {
    const t = text.trim()
    if (!t.startsWith('|')) {continue}
    const cells = t.split('|').slice(1, -1).map((c) => c.trim())
    if (/^-+$/.test(cells[0]?.replace(/:/g, '') ?? '') || /^id$/i.test(cells[0] ?? '')) {continue}
    if (cells.length !== 5) {
      errors.push(`Sources line ${n}: 5 columns (Id | URL | Retrieved | Title | Excerpt), found ${cells.length}`)
      continue
    }
    const [id, url, retrieved, title, excerpt] = cells
    out.push({ id: id.toUpperCase(), url, retrieved, title, excerpt })
  }
  return out
}

function checkSource(s: SeedSource, now: Date, errors: string[]) {
  if (!/^S\d{1,3}$/.test(s.id)) {errors.push(`Source ${s.id}: ids are S1, S2, ...`)}
  let u: URL | null = null
  try { u = new URL(s.url) } catch { /* below */ }
  if (!u || u.protocol !== 'https:' || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(u.hostname) || /^\d+(\.\d+){3}$/.test(u.hostname)) {
    errors.push(`Source ${s.id}: an https link to a public site`)
  }
  if (!ISO.test(s.retrieved) || Number.isNaN(dayOf(s.retrieved))) {errors.push(`Source ${s.id}: retrieved date as YYYY-MM-DD`)}
  else {
    const age = (now.getTime() - dayOf(s.retrieved)) / DAY
    if (age < -1) {errors.push(`Source ${s.id}: retrieved date is in the future`)}
    if (age > 90) {errors.push(`Source ${s.id}: retrieved more than 90 days ago, check it again`)}
  }
  if (s.title.length < 3 || s.title.length > 300) {errors.push(`Source ${s.id}: a title of 3 to 300 characters`)}
  if (s.excerpt.length < 10 || s.excerpt.length > 500) {errors.push(`Source ${s.id}: an excerpt of 10 to 500 characters (the text the cluster rests on)`)}
}

function checkCluster(c: SeedCluster, ids: Set<string>, errors: string[]) {
  const where = `Cluster "${c.name}" (line ${c.line})`
  if (!c.annotation) {
    errors.push(`${where}: add [intent: ...; page: ...; sources: S1] after the target`)
    return
  }
  const unknown = parseAnnotation(c.annotation).keys.filter((k) => !ANNOTATION_KEYS.includes(k))
  if (unknown.length) {errors.push(`${where}: unknown fields ${unknown.join(', ')} (only intent, page, sources)`)}
  if (!c.intent || !(SEED_INTENTS as readonly string[]).includes(c.intent)) {errors.push(`${where}: intent is one of ${SEED_INTENTS.join(', ')}`)}
  if (!c.page || !(SEED_PAGE_TYPES as readonly string[]).includes(c.page)) {errors.push(`${where}: page is one of ${SEED_PAGE_TYPES.join(', ')}`)}
  if (c.sources.length === 0) {errors.push(`${where}: no sources (every cluster needs provenance)`)}
  const missing = c.sources.filter((s) => !ids.has(s))
  if (missing.length) {errors.push(`${where}: sources ${missing.join(', ')} are not in the Sources table`)}
}

/** Lines that would loosen a hard limit in code. Code wins anyway; a seed that says otherwise is refused. */
function capProblems(md: string): string[] {
  const out: string[] = []
  md.replace(/\r\n/g, '\n').split('\n').forEach((l, i) => {
    const n = i + 1
    const nums = (re: RegExp) => Array.from(l.matchAll(re)).map((m) => Math.max(...m.slice(1).filter(Boolean).map(Number)))
    if (/tier 1/i.test(l)) {
      for (const v of nums(/(\d+)(?:\s*-\s*(\d+))?\s*(?:changes?\s*)?(?:per|a|\/)\s*week/gi)) {
        if (v > TIER1_PER_WEEK) {out.push(`Line ${n}: Tier 1 is at most ${TIER1_PER_WEEK} a week (hard limit), the seed says ${v}`)}
      }
    }
    if (/same page|page again|cooldown/i.test(l)) {
      for (const v of nums(/(\d+)\s*days?/gi)) {
        if (v < PAGE_COOLDOWN_DAYS) {out.push(`Line ${n}: a page waits ${PAGE_COOLDOWN_DAYS} days between changes (hard limit), the seed says ${v}`)}
      }
    }
    if (/new (indexable )?pages?/i.test(l)) {
      for (const v of nums(/(\d+)(?:\s*-\s*(\d+))?\s*new (?:indexable )?pages?\s*(?:per|a|\/)\s*week/gi)) {
        if (v > NEW_PAGES_PER_WEEK) {out.push(`Line ${n}: at most ${NEW_PAGES_PER_WEEK} new pages a week (hard limit), the seed says ${v}`)}
      }
    }
    if (/search/i.test(l)) {
      for (const v of nums(/(\d+)\s*(?:web )?searches\s*(?:per|a|\/)\s*month/gi)) {
        if (v > WEB_SEARCH_PER_MONTH) {out.push(`Line ${n}: web search is at most ${WEB_SEARCH_PER_MONTH} a month (hard limit), the seed says ${v}`)}
      }
    }
  })
  return out
}

/**
 * Every check that needs no network: format, sections, review date,
 * clusters with intent / page type / sources, sources table, repeated
 * keywords and clusters, instructions or code in the text, pricing copy,
 * banned claims, hard limits.
 */
export function validateSeed(md: string, now = new Date()): SeedValidation {
  const errors: string[] = []
  const warnings: string[] = []
  const text = md.replace(/\r\n/g, '\n')
  const parsed = parseSeed(text)

  const fm = /^seed format:\s*(\d+)\s*$/im.exec(text)
  const format = fm ? Number(fm[1]) : null
  if (format !== SEED_FORMAT) {errors.push(`Add the line "Seed format: ${SEED_FORMAT}" (docs/seo-seed-format.md)${format ? `, found ${format}` : ''}`)}

  const rb = /^review by:\s*(\S+)\s*$/im.exec(text)
  const reviewBy = rb ? rb[1] : null
  if (!reviewBy || !ISO.test(reviewBy)) {errors.push('Add "Review by: YYYY-MM-DD" (at most 31 days ahead)')}
  else {
    const ahead = (dayOf(reviewBy) - dayOf(now.toISOString().slice(0, 10))) / DAY
    if (ahead < 0) {errors.push(`Review by ${reviewBy} is in the past`)}
    if (ahead > 31) {errors.push(`Review by ${reviewBy} is more than 31 days ahead (research is twice a month)`)}
  }

  const sections = seedSections(text)
  for (const title of Array.from(sections.keys())) {
    if (!title) {continue}
    if (!SEED_SECTIONS.some((s) => title.startsWith(s))) {errors.push(`Unknown section "## ${title}" (allowed: ${SEED_SECTIONS.join(', ')})`)}
  }
  for (const s of REQUIRED_SECTIONS) {
    if (!Array.from(sections.keys()).some((t) => t.startsWith(s))) {errors.push(`Missing section "## ${s}"`)}
  }
  if (/^#{3,}\s/m.test(text)) {errors.push('No ### subsections: one level of "## " sections only')}

  const sourceLines = Array.from(sections.entries()).find(([t]) => t.startsWith('sources'))?.[1] ?? []
  const sources = parseSources(sourceLines, errors)
  const ids = new Set<string>()
  for (const s of sources) {
    if (ids.has(s.id)) {errors.push(`Source ${s.id} appears twice`)}
    ids.add(s.id)
    checkSource(s, now, errors)
  }
  if (sources.length === 0) {errors.push('The Sources table is empty')}
  for (const s of sources) {
    if (preferOtherHost(s.url)) {warnings.push(`Source ${s.id} is on ${new URL(s.url).hostname}, which blocks automated checks: prefer the publisher's own blog or news page`)}
  }
  if (sourcesTableHasGap(text)) {warnings.push('The Sources table has a blank line inside it (repairs remove it)')}

  if (parsed.competitors.length === 0) {errors.push('No competitors in the "## Competitors" table')}
  if (parsed.clusters.length === 0) {errors.push('No clusters under "Brand side:" / "Creator side:"')}
  const used = new Set<string>()
  const names = new Map<string, number>()
  for (const c of parsed.clusters) {
    checkCluster(c, ids, errors)
    c.sources.forEach((s) => used.add(s))
    const key = `${c.audience}|${c.intent ?? ''}|${c.name.toLowerCase()}`
    if (names.has(key)) {errors.push(`Cluster "${c.name}" (line ${c.line}) repeats line ${names.get(key)} with the same intent: one cluster per intent`)}
    else {names.set(key, c.line)}
  }
  if (parsed.repeated.length) {errors.push(`Keywords in more than one cluster: ${Array.from(new Set(parsed.repeated)).join(', ')}`)}
  const unused = sources.filter((s) => !used.has(s.id)).map((s) => s.id)
  if (unused.length) {warnings.push(`Sources no cluster uses: ${unused.join(', ')}`)}

  for (const hit of injectionLines(text)) {errors.push(`Line ${hit.line} reads as an instruction or code: "${hit.text}"`)}

  // Pricing copy and banned claims: everywhere except "Content rules", which
  // says what never to write.
  for (const [title, lines] of Array.from(sections.entries())) {
    if (title.startsWith('content rules')) {continue}
    const body = lines.map((l) => l.text).join('\n')
    for (const h of pricingDrift(body)) {errors.push(`Pricing wording in "${title || 'top'}": "${h.snippet}" (${h.rule})`)}
    for (const { text: l, n } of lines) {
      for (const [re, what] of BANNED_CLAIMS) {
        if (re.test(l)) {errors.push(`Line ${n}: ${what} are not allowed in a seed`)}
      }
    }
  }
  errors.push(...capProblems(text))
  warnings.push(...parsed.warnings)

  return { ok: errors.length === 0, format, errors, warnings, review_by: reviewBy, sources, parsed }
}

export interface ClusterChange { name: string; audience: string; change: 'added' | 'removed' | 'changed'; detail: string }

/** Added, removed and changed clusters between two seeds, for the approval card. */
export function seedClusterDiff(beforeMd: string, afterMd: string): ClusterChange[] {
  const key = (c: SeedCluster) => `${c.audience}|${c.name.toLowerCase()}`
  const before = new Map(parseSeed(beforeMd).clusters.map((c) => [key(c), c]))
  const after = new Map(parseSeed(afterMd).clusters.map((c) => [key(c), c]))
  const out: ClusterChange[] = []
  for (const [k, c] of Array.from(after.entries())) {
    const b = before.get(k)
    if (!b) {
      out.push({ name: c.name, audience: c.audience, change: 'added', detail: `${c.intent ?? '?'} ${c.page ?? '?'}, ${c.keywords.length} keywords, sources ${c.sources.join(', ') || 'none'}` })
      continue
    }
    const parts: string[] = []
    const addKw = c.keywords.filter((x) => !b.keywords.includes(x))
    const delKw = b.keywords.filter((x) => !c.keywords.includes(x))
    if (addKw.length) {parts.push(`+ ${addKw.join(', ')}`)}
    if (delKw.length) {parts.push(`- ${delKw.join(', ')}`)}
    if (b.intent !== c.intent) {parts.push(`intent ${b.intent ?? 'none'} to ${c.intent ?? 'none'}`)}
    if (b.page !== c.page) {parts.push(`page ${b.page ?? 'none'} to ${c.page ?? 'none'}`)}
    if (b.priority !== c.priority) {parts.push(`priority ${b.priority} to ${c.priority}`)}
    if (b.sources.join(',') !== c.sources.join(',')) {parts.push(`sources ${c.sources.join(', ') || 'none'}`)}
    if (parts.length) {out.push({ name: c.name, audience: c.audience, change: 'changed', detail: parts.join('; ') })}
  }
  for (const [k, b] of Array.from(before.entries())) {
    if (!after.has(k)) {out.push({ name: b.name, audience: b.audience, change: 'removed', detail: `${b.keywords.length} keywords` })}
  }
  return out
}

export function clusterDiffText(changes: ClusterChange[]): string {
  if (changes.length === 0) {return 'No cluster changes.'}
  const sign = { added: '+', removed: '-', changed: '~' } as const
  return changes.map((c) => `${sign[c.change]} [${c.audience}] ${c.name}: ${c.detail}`).join('\n')
}

/** Trust level of a source by its host. */
export function sourceTrust(url: string, competitorDomains: string[]): 'first_party' | 'official' | 'competitor' | 'third_party' {
  let host = ''
  try { host = new URL(url).hostname.replace(/^www\./, '') } catch { return 'third_party' }
  if (host === 'infoishai.com' || host.endsWith('.infoishai.com')) {return 'first_party'}
  if (/(^|\.)(google\.com|youtube\.com|developers\.google\.com|support\.google\.com|linkedin\.com|x\.com|tiktok\.com|instagram\.com)$/.test(host)) {return 'official'}
  if (competitorDomains.some((d) => host === d || host.endsWith(`.${d}`))) {return 'competitor'}
  return 'third_party'
}

export type SourceProblem = 'ok' | 'gone' | 'unreadable' | 'http_error' | 'unused'
export interface SourceReport { id: string; url: string; status: number | null; problem: SourceProblem; used_by: string[]; prefer_other: boolean }

/**
 * One row per source for the validate answer: the link check's status, what
 * is wrong (gone = 404 / 410, unreadable = no answer, http_error = another
 * 4xx / 5xx, unused = no cluster cites it) and the clusters that cite it.
 * checked = false when the link was not fetched (over the check limit).
 */
export function sourceReport(v: SeedValidation, status: Map<string, number | null>): SourceReport[] {
  return v.sources.map((s) => {
    const used_by = v.parsed.clusters.filter((c) => c.sources.includes(s.id)).map((c) => c.name)
    const st = status.has(s.id) ? status.get(s.id) ?? null : null
    const problem: SourceProblem = !status.has(s.id) ? (used_by.length ? 'ok' : 'unused')
      : st === 404 || st === 410 ? 'gone'
      : st === null ? 'unreadable'
      : st >= 400 ? 'http_error'
      : used_by.length === 0 ? 'unused' : 'ok'
    return { id: s.id, url: s.url, status: st, problem, used_by, prefer_other: preferOtherHost(s.url) }
  })
}
