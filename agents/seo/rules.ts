// Agent 2 pure rules: no network, no model. Tested by npm run seo:check.

export const DAY = 86_400_000
export const isoDay = (t: number | Date) => new Date(t).toISOString().slice(0, 10)

// ---------- schedule ----------

/** Karachi weekday (UTC+5, no DST): 0 = Sunday ... 6 = Saturday. */
export function karachiWeekday(now: Date): number {
  return new Date(now.getTime() + 5 * 3_600_000).getUTCDay()
}

export type Mode = 'measure' | 'plan'

/** --measure / --plan win; else Monday = measure, Thursday = plan, other days nothing. */
export function pickMode(now: Date, flags: { measure?: boolean; plan?: boolean }): Mode | null {
  if (flags.measure) {return 'measure'}
  if (flags.plan) {return 'plan'}
  const d = karachiWeekday(now)
  return d === 1 ? 'measure' : d === 4 ? 'plan' : null
}

/** ISO week, e.g. 2026-W52 (dedupe keys: one report a week, one proposal per page and kind a week). */
export function isoWeek(now: Date): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
  const day = d.getUTCDay() || 7
  d.setUTCDate(d.getUTCDate() + 4 - day)
  const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1)
  const week = Math.ceil(((d.getTime() - yearStart) / DAY + 1) / 7)
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`
}

/**
 * The days to pull: from the day after the last one we hold (minus repull
 * days, which Google revises), else first_run_days back, up to lag days ago,
 * oldest first, at most maxDays.
 */
export function daysToPull(lastDate: string | null, now: Date, o: { lagDays: number; firstRunDays: number; repullDays: number; maxDays: number }): string[] {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  const end = today - o.lagDays * DAY
  let start = lastDate ? Date.parse(`${lastDate}T00:00:00Z`) + DAY - o.repullDays * DAY : end - (o.firstRunDays - 1) * DAY
  if (start < end - 485 * DAY) {start = end - 485 * DAY}
  const out: string[] = []
  for (let t = start; t <= end && out.length < o.maxDays; t += DAY) {out.push(isoDay(t))}
  return out
}

// ---------- budget ----------

export interface BudgetState {
  sharedPct: number
  pauseAtPct: number
  seoSpentUsd: number
  runCostUsd: number
  ownCapUsd: number
}

/** May this run make another model call? Never past the shared pause or the agent's own cap. */
export function budgetGate(b: BudgetState): { ok: true } | { ok: false; reason: string } {
  if (b.sharedPct >= b.pauseAtPct) {return { ok: false, reason: `shared budget at ${Math.round(b.sharedPct)}% (pause at ${b.pauseAtPct}%)` }}
  if (b.seoSpentUsd + b.runCostUsd >= b.ownCapUsd) {return { ok: false, reason: `SEO agent at $${(b.seoSpentUsd + b.runCostUsd).toFixed(2)} of its $${b.ownCapUsd} this month` }}
  return { ok: true }
}

/** Web searches left for this run: never past the month's limit. */
export function webSearchesLeft(usedThisMonth: number, monthLimit: number, perRun: number): number {
  return Math.max(0, Math.min(perRun, monthLimit - usedThisMonth))
}

// ---------- Search Console rows ----------

export interface GscRow {
  query: string
  page: string
  clicks: number
  impressions: number
  ctr: number
  position: number
}

/** Our path for a GSC page URL, or null for another host. No trailing slash (except /), no query or hash. */
export function pathFromUrl(url: string, siteUrl: string): string | null {
  try {
    const u = new URL(url)
    const site = new URL(siteUrl)
    const host = (h: string) => h.toLowerCase().replace(/^www\./, '')
    if (host(u.hostname) !== host(site.hostname)) {return null}
    let p = u.pathname.replace(/\/+$/, '')
    if (p === '') {p = '/'}
    return decodeURIComponent(p).toLowerCase()
  } catch {
    return null
  }
}

/** The page URL Search Console reports for a path. */
export function urlForPath(path: string, siteUrl: string): string {
  return new URL(path, siteUrl).toString()
}

/** Totals of a set of rows; position weighted by impressions. */
export function totals(rows: Pick<GscRow, 'clicks' | 'impressions' | 'position'>[]): { clicks: number; impressions: number; ctr: number; position: number | null } {
  let clicks = 0
  let impressions = 0
  let posSum = 0
  for (const r of rows) {
    clicks += r.clicks
    impressions += r.impressions
    posSum += r.position * r.impressions
  }
  return {
    clicks, impressions,
    ctr: impressions > 0 ? Math.round((clicks / impressions) * 10_000) / 10_000 : 0,
    position: impressions > 0 ? Math.round((posSum / impressions) * 10) / 10 : null,
  }
}

// Rough organic CTR by position (page 1 and 2). Only used to spot pages far
// below what their position usually gets.
const CTR_BY_POSITION = [0.28, 0.16, 0.11, 0.08, 0.065, 0.05, 0.04, 0.032, 0.027, 0.023, 0.018, 0.015, 0.013, 0.011, 0.01, 0.009, 0.008, 0.007, 0.0065, 0.006]
export function expectedCtr(position: number): number {
  const i = Math.min(CTR_BY_POSITION.length - 1, Math.max(0, Math.round(position) - 1))
  return CTR_BY_POSITION[i]
}

export type CandidateType = 'striking' | 'low_ctr' | 'cannibal' | 'decay'

export interface Candidate {
  id: number
  type: CandidateType
  path: string
  query: string | null
  // What the card shows: the rows behind the finding (28 days).
  evidence: { query?: string; page?: string; clicks: number; impressions: number; ctr: number; position: number }[]
  summary: string
  score: number
}

export interface DetectOptions {
  siteUrl: string
  minImpressions: number
  decayShare: number
  decayMinClicks: number
  maxCandidates: number
  // Paths that may get a proposal now (our pages, not in cooldown, nothing pending).
  allowed: (path: string) => boolean
}

/**
 * Monday triage input, from query x page rows for the last 28 days and the
 * 28 before: positions 5 to 20 with impressions, CTR far below the usual
 * for the position, two or more of our pages splitting one query, pages
 * whose clicks fell. Strongest first, one entry per path and type.
 */
export function detectCandidates(current: GscRow[], previous: GscRow[], o: DetectOptions): Candidate[] {
  const withPath = (rows: GscRow[]) => rows
    .map((r) => ({ ...r, path: pathFromUrl(r.page, o.siteUrl) }))
    .filter((r): r is GscRow & { path: string } => r.path !== null)
  const cur = withPath(current)
  const prev = withPath(previous)
  const out: Omit<Candidate, 'id'>[] = []
  const ev = (r: GscRow) => ({ query: r.query, page: r.page, clicks: r.clicks, impressions: r.impressions, ctr: r.ctr, position: Math.round(r.position * 10) / 10 })

  for (const r of cur) {
    if (!o.allowed(r.path) || r.impressions < o.minImpressions) {continue}
    if (r.position >= 5 && r.position <= 20) {
      out.push({ type: 'striking', path: r.path, query: r.query, evidence: [ev(r)], score: r.impressions / r.position,
        summary: `"${r.query}" at position ${r.position.toFixed(1)} with ${r.impressions} impressions` })
    }
    if (r.position <= 10 && r.impressions >= Math.max(100, o.minImpressions) && r.ctr < expectedCtr(r.position) * 0.5) {
      out.push({ type: 'low_ctr', path: r.path, query: r.query, evidence: [ev(r)], score: r.impressions * (expectedCtr(r.position) - r.ctr),
        summary: `"${r.query}": CTR ${(r.ctr * 100).toFixed(1)}% at position ${r.position.toFixed(1)} (usual about ${(expectedCtr(r.position) * 100).toFixed(0)}%)` })
    }
  }

  const byQuery = new Map<string, (GscRow & { path: string })[]>()
  for (const r of cur) {
    if (r.impressions < 10) {continue}
    byQuery.set(r.query, [...(byQuery.get(r.query) ?? []), r])
  }
  for (const [query, rows] of byQuery) {
    const paths = new Set(rows.map((r) => r.path))
    if (paths.size < 2) {continue}
    const total = rows.reduce((s, r) => s + r.impressions, 0)
    if (total < o.minImpressions) {continue}
    const split = rows.filter((r) => r.impressions / total >= 0.2)
    if (new Set(split.map((r) => r.path)).size < 2) {continue}
    // The weaker page is the one to point at the stronger one (internal links).
    const sorted = [...split].sort((a, b) => b.clicks - a.clicks || a.position - b.position)
    const target = sorted.slice(1).find((r) => o.allowed(r.path))
    if (!target) {continue}
    out.push({ type: 'cannibal', path: target.path, query, evidence: split.map(ev), score: total / 2,
      summary: `"${query}" split across ${split.length} of our pages (${split.map((r) => r.path).join(', ')})` })
  }

  const clicksByPath = (rows: (GscRow & { path: string })[]) => {
    const m = new Map<string, number>()
    for (const r of rows) {m.set(r.path, (m.get(r.path) ?? 0) + r.clicks)}
    return m
  }
  const nowClicks = clicksByPath(cur)
  for (const [path, before] of clicksByPath(prev)) {
    if (!o.allowed(path) || before < o.decayMinClicks) {continue}
    const after = nowClicks.get(path) ?? 0
    if (after <= before * (1 - o.decayShare)) {
      out.push({ type: 'decay', path, query: null, score: before - after,
        evidence: [{ page: urlForPath(path, o.siteUrl), clicks: after, impressions: 0, ctr: 0, position: 0 }],
        summary: `${path}: clicks ${before} to ${after} (28 days vs the 28 before)` })
    }
  }

  const seen = new Set<string>()
  return out
    .sort((a, b) => b.score - a.score)
    .filter((c) => {
      const k = `${c.type}|${c.path}`
      if (seen.has(k)) {return false}
      seen.add(k)
      return true
    })
    .slice(0, o.maxCandidates)
    .map((c, i) => ({ ...c, id: i + 1 }))
}

/** Which Tier 1 kinds a path takes: FAQ and internal links render on blog posts only. */
export function tier1KindsFor(path: string): ('title' | 'description' | 'faq' | 'internal_links')[] {
  return path.startsWith('/blog/') ? ['title', 'description', 'faq', 'internal_links'] : ['title', 'description']
}

// ---------- our own pages ----------

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }
export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return Number.isFinite(n) ? String.fromCodePoint(n) : m
    }
    return ENTITIES[e.toLowerCase()] ?? m
  })
}

/** <title> and meta description of one of our pages, as served. */
export function extractMeta(html: string): { title: string | null; description: string | null } {
  const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]
  const metas = html.match(/<meta\b[^>]*>/gi) ?? []
  let description: string | null = null
  for (const m of metas) {
    if (/\bname\s*=\s*["']description["']/i.test(m)) {
      description = m.match(/\bcontent\s*=\s*"([^"]*)"/i)?.[1] ?? m.match(/\bcontent\s*=\s*'([^']*)'/i)?.[1] ?? null
      break
    }
  }
  const clean = (s: string | null | undefined) => (s == null ? null : decodeEntities(s).replace(/\s+/g, ' ').trim() || null)
  return { title: clean(title), description: clean(description) }
}

// ---------- robots.txt ----------

interface RobotsRule { allow: boolean; pattern: string }

function robotsGroups(txt: string): { agents: string[]; rules: RobotsRule[] }[] {
  const groups: { agents: string[]; rules: RobotsRule[] }[] = []
  let current: { agents: string[]; rules: RobotsRule[] } | null = null
  let lastWasAgent = false
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim()
    const m = line.match(/^([a-z-]+)\s*:\s*(.*)$/i)
    if (!m) {continue}
    const key = m[1].toLowerCase()
    const value = m[2].trim()
    if (key === 'user-agent') {
      if (!current || !lastWasAgent) {
        current = { agents: [], rules: [] }
        groups.push(current)
      }
      current.agents.push(value.toLowerCase())
      lastWasAgent = true
    } else if ((key === 'allow' || key === 'disallow') && current) {
      lastWasAgent = false
      if (key === 'disallow' && value === '') {continue}
      current.rules.push({ allow: key === 'allow', pattern: value })
    } else {
      lastWasAgent = false
    }
  }
  return groups
}

function patternMatches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith('$')
  const body = (anchored ? pattern.slice(0, -1) : pattern).split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')
  return new RegExp(`^${body}${anchored ? '$' : ''}`).test(path)
}

/**
 * Whether robots.txt lets our user agent fetch the path: the group naming
 * our agent (product token, case-insensitive), else the * group; the
 * longest matching rule wins, Allow on a tie. No robots.txt = allowed.
 */
export function robotsAllows(txt: string | null, userAgent: string, path: string): boolean {
  if (!txt) {return true}
  const token = userAgent.split('/')[0].trim().toLowerCase()
  const groups = robotsGroups(txt)
  const mine = groups.filter((g) => g.agents.some((a) => a !== '*' && token.startsWith(a)))
  const rules = (mine.length ? mine : groups.filter((g) => g.agents.includes('*'))).flatMap((g) => g.rules)
  let best: RobotsRule | null = null
  for (const r of rules) {
    if (!patternMatches(r.pattern, path)) {continue}
    if (!best || r.pattern.length > best.pattern.length || (r.pattern.length === best.pattern.length && r.allow)) {best = r}
  }
  return best ? best.allow : true
}

export function robotsSitemaps(txt: string | null): string[] {
  if (!txt) {return []}
  return Array.from(txt.matchAll(/^\s*sitemap\s*:\s*(\S+)/gim), (m) => m[1])
}

// ---------- sitemaps, RSS, trends ----------

const tag = (xml: string, name: string) => xml.match(new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`, 'i'))?.[1]
const text = (s: string | undefined) => (s == null ? null : decodeEntities(s.replace(/^<!\[CDATA\[|\]\]>$/g, '')).trim() || null)

export function parseSitemap(xml: string): { kind: 'index' | 'urlset'; entries: { loc: string; lastmod: string | null }[] } {
  const kind = /<sitemapindex\b/i.test(xml) ? 'index' : 'urlset'
  const blocks = xml.match(kind === 'index' ? /<sitemap\b[\s\S]*?<\/sitemap>/gi : /<url\b[\s\S]*?<\/url>/gi) ?? []
  const entries = blocks
    .map((b) => ({ loc: text(tag(b, 'loc')), lastmod: text(tag(b, 'lastmod')) }))
    .filter((e): e is { loc: string; lastmod: string | null } => !!e.loc && /^https?:\/\//.test(e.loc))
  return { kind, entries }
}

export function parseFeed(xml: string): { url: string; title: string | null; date: string | null }[] {
  const items = xml.match(/<item\b[\s\S]*?<\/item>/gi)
  if (items) {
    return items.map((i) => ({ url: text(tag(i, 'link')) ?? '', title: text(tag(i, 'title')), date: text(tag(i, 'pubDate')) ?? text(tag(i, 'dc:date')) }))
      .filter((i) => /^https?:\/\//.test(i.url))
  }
  // Atom
  return (xml.match(/<entry\b[\s\S]*?<\/entry>/gi) ?? []).map((e) => ({
    url: e.match(/<link\b[^>]*href\s*=\s*["']([^"']+)["']/i)?.[1] ?? '',
    title: text(tag(e, 'title')),
    date: text(tag(e, 'updated')) ?? text(tag(e, 'published')),
  })).filter((i) => /^https?:\/\//.test(i.url))
}

/** Google Trending Now RSS (trends.google.com/trending/rss?geo=XX): titles and approximate traffic. */
export function parseTrends(xml: string): { title: string; traffic: string | null; news: string[] }[] {
  return (xml.match(/<item\b[\s\S]*?<\/item>/gi) ?? []).map((i) => ({
    title: text(tag(i, 'title')) ?? '',
    traffic: text(tag(i, 'ht:approx_traffic')),
    news: Array.from(i.matchAll(/<ht:news_item_title>([\s\S]*?)<\/ht:news_item_title>/gi), (m) => text(m[1]) ?? '').filter(Boolean).slice(0, 3),
  })).filter((t) => t.title)
}

/** Whole-word match against the AI / tech word list (title or its news headlines). */
export function isTechTrend(t: { title: string; news: string[] }, words: readonly string[]): boolean {
  const hay = `${t.title} ${t.news.join(' ')}`.toLowerCase()
  return words.some((w) => new RegExp(`(^|[^a-z0-9])${w.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`).test(hay))
}

/** Pages worth a look in a competitor diff: articles, guides, landing pages; not tags, authors, pagination, files. */
export function contentLikeUrl(url: string): boolean {
  try {
    const p = new URL(url).pathname.toLowerCase()
    if (p === '/' || p.length < 4) {return false}
    if (/\/(tag|tags|category|categories|author|authors|page|wp-content|feed|cdn-cgi|search|login|signup|cart|legal|privacy|terms)(\/|$)/.test(p)) {return false}
    if (/\.(xml|pdf|jpe?g|png|gif|webp|svg|zip|mp4|css|js)$/.test(p)) {return false}
    return true
  } catch {
    return false
  }
}

// ---------- URL inventory (schema 7, mirrors src/lib/seo/inventory.ts) ----------

/** Pages a Tier 1 edit must not touch: being merged, redirected or archived, or competing with another page. */
export function tier1BlockedPaths(rows: { path: string; status: string; competing_path: string | null }[]): string[] {
  return rows.filter((r) => ['merge', 'redirect_proposed', 'archive'].includes(r.status) || !!r.competing_path).map((r) => r.path)
}

/** Clusters a kept, indexable page already covers, with that page (the primary first). */
export function coveredClusters(rows: { path: string; source: string; cluster: string | null; status: string; is_primary: boolean; indexable: boolean }[]): { cluster: string; page: string }[] {
  const out = new Map<string, { cluster: string; page: string; primary: boolean }>()
  for (const r of rows) {
    if (!r.cluster || !r.indexable || !['keep', 'refresh'].includes(r.status) || r.source === 'brief' || r.source === 'draft') {continue}
    const key = r.cluster.trim().toLowerCase()
    const had = out.get(key)
    if (!had || (r.is_primary && !had.primary)) {out.set(key, { cluster: r.cluster, page: r.path, primary: r.is_primary })}
  }
  return Array.from(out.values()).map(({ cluster, page }) => ({ cluster, page }))
}
