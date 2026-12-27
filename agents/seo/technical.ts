// Agent 2 technical SEO checks on our own site (v4.1 section 10). Detection
// only (Tier 0): it reads our sitemap, robots.txt and pages and reports
// issues to POST /api/admin/seo/issues. It never changes the site. The issue
// types, tiers and the pricing scan live in src/lib/seo/technical.ts (the
// image copies that file). Core Web Vitals are not checked.
//
// Weekly in the Monday run, and on demand after a deploy:
//   npm run seo -- --technical            (records a run with counts.mode 'technical')
//   npm run seo:dry -- --technical        (prints the issues, writes nothing)

import type { SeoConfig } from '../lib/config.ts'
import { pricingDrift, SEVERITY_ORDER, TECH_ISSUE_TYPE_LIST, TECH_ISSUE_TYPES, TECH_MAX_ISSUES_PER_REPORT, type TechIssueType } from '../../src/lib/seo/technical.ts'
import { TITLE_TARGET_MAX } from '../../src/lib/seo/limits.ts'
import { decodeEntities, parseSitemap, robotsAllows } from './rules.ts'

export interface TechIssue {
  type: TechIssueType
  url: string
  key?: string
  summary: string
  affected_urls?: string[]
  evidence?: Record<string, unknown>
}

export interface PageFacts { url: string; title: string | null; description: string | null; links: string[]; issues: TechIssue[] }

// The scan flags what the agent's target allows (src/lib/seo/limits.ts).
const TITLE_MAX = TITLE_TARGET_MAX

function attr(tag: string, name: string): string | null {
  const m = tag.match(new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'))
  return m ? decodeEntities(m[2] ?? m[3] ?? m[4] ?? '') : null
}

function tags(html: string, name: string): string[] {
  return html.match(new RegExp(`<${name}\\b[^>]*>`, 'gi')) ?? []
}

/** Absolute URL without hash; trailing slash dropped except the root. */
export function normalizeUrl(href: string, base: string): string | null {
  try {
    const u = new URL(href, base)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {return null}
    u.hash = ''
    if (u.pathname.length > 1) {u.pathname = u.pathname.replace(/\/+$/, '')}
    return u.toString()
  } catch {
    return null
  }
}

const sameOrigin = (url: string, site: string) => {
  try { return new URL(url).origin === new URL(site).origin } catch { return false }
}

/** Visible text: scripts, styles and tags removed. */
export function pageText(html: string): string {
  return decodeEntities(html.replace(/<script\b[\s\S]*?<\/script>/gi, ' ').replace(/<style\b[\s\S]*?<\/style>/gi, ' ').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ').trim()
}

/** One page of ours, fetched with status 200: every check that reads the HTML. Pure. */
export function analyzePage(url: string, html: string, siteUrl: string): PageFacts {
  const issues: TechIssue[] = []
  const head = html.slice(0, Math.max(html.search(/<\/head>/i), 0) || html.length)

  // noindex in a robots / googlebot meta tag.
  for (const t of tags(head, 'meta')) {
    const name = (attr(t, 'name') ?? '').toLowerCase()
    if ((name === 'robots' || name === 'googlebot') && /noindex/i.test(attr(t, 'content') ?? '')) {
      issues.push({ type: 'noindex', url, summary: `The page says noindex (${name}) but the sitemap lists it`, evidence: { meta: name, content: attr(t, 'content') } })
    }
  }

  // Canonical to another URL.
  const canon = tags(head, 'link').find((t) => (attr(t, 'rel') ?? '').toLowerCase().split(/\s+/).includes('canonical'))
  const canonUrl = canon ? normalizeUrl(attr(canon, 'href') ?? '', url) : null
  const self = normalizeUrl(url, url)
  if (canonUrl && self && canonUrl.replace(/\?.*$/, '') !== self.replace(/\?.*$/, '')) {
    issues.push({ type: 'canonical_mismatch', url, key: canonUrl, summary: `Canonical points to ${canonUrl}`, evidence: { canonical: canonUrl } })
  }

  // Title, description, Open Graph.
  const titleM = head.match(/<title[^>]*>([\s\S]*?)<\/title>/i)
  const title = titleM ? decodeEntities(titleM[1]).replace(/\s+/g, ' ').trim() || null : null
  const metas = tags(head, 'meta')
  const metaContent = (pred: (t: string) => boolean) => {
    const t = metas.find(pred)
    return t ? (attr(t, 'content') ?? '').trim() || null : null
  }
  const description = metaContent((t) => (attr(t, 'name') ?? '').toLowerCase() === 'description')
  if (title && title.length > TITLE_MAX) {
    issues.push({ type: 'title_truncation', url, summary: `Title is ${title.length} characters (search results cut near ${TITLE_MAX})`, evidence: { title, length: title.length } })
  }
  const og = (p: string) => metaContent((t) => (attr(t, 'property') ?? attr(t, 'name') ?? '').toLowerCase() === p)
  const missingOg = ['og:title', 'og:image'].filter((p) => !og(p))
  if (missingOg.length) {
    issues.push({ type: 'og_missing', url, key: missingOg.join(','), summary: `Missing ${missingOg.join(' and ')}`, evidence: { missing: missingOg } })
  }

  // Structured data: every JSON-LD block parses and names @context and @type.
  const blocks = [...html.matchAll(/<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1])
  blocks.forEach((raw, i) => {
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch (err) {
      issues.push({ type: 'schema_error', url, key: `parse:${i}`, summary: `JSON-LD block ${i + 1} does not parse`, evidence: { block: i + 1, error: String((err as Error).message).slice(0, 200) } })
      return
    }
    // Each root names @context; each root (or each @graph item) names @type.
    const isObj = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object' && !Array.isArray(x)
    const roots = Array.isArray(parsed) ? parsed : [parsed]
    if (!roots.length || roots.some((r) => !isObj(r) || !r['@context'])) {
      issues.push({ type: 'schema_error', url, key: `context:${i}`, summary: `JSON-LD block ${i + 1} has no @context`, evidence: { block: i + 1 } })
    }
    const typed = roots.flatMap((r) => (isObj(r) && Array.isArray(r['@graph']) ? r['@graph'] as unknown[] : [r]))
    const untyped = typed.filter((x) => !isObj(x) || !x['@type'])
    if (untyped.length) {
      issues.push({ type: 'schema_error', url, key: `type:${i}`, summary: `JSON-LD block ${i + 1} has an item without @type`, evidence: { block: i + 1, items: untyped.length } })
    }
  })

  // Pricing and fee claims in the visible text.
  for (const hit of pricingDrift(pageText(html), new URL(url).pathname)) {
    issues.push({ type: 'pricing_drift', url, key: `${hit.rule}:${hit.snippet.slice(0, 120)}`, summary: `Pricing wording (${hit.rule.replace(/_/g, ' ')}): "${hit.snippet.slice(0, 160)}"`, evidence: { rule: hit.rule, snippet: hit.snippet } })
  }

  // Internal links for the link check.
  const links = new Set<string>()
  for (const t of tags(html, 'a')) {
    const href = attr(t, 'href')
    if (!href || href.startsWith('#') || /^(mailto|tel|javascript):/i.test(href)) {continue}
    const abs = normalizeUrl(href, url)
    if (abs && sameOrigin(abs, siteUrl)) {links.add(abs)}
  }
  return { url, title, description, links: [...links], issues }
}

/** Titles or descriptions used on more than one page. Pure. */
export function duplicateMetadata(pages: { url: string; title: string | null; description: string | null }[]): TechIssue[] {
  const out: TechIssue[] = []
  for (const field of ['title', 'description'] as const) {
    const by = new Map<string, string[]>()
    for (const p of pages) {
      const v = p[field]?.trim().toLowerCase()
      if (v) {by.set(v, [...(by.get(v) ?? []), p.url])}
    }
    for (const [v, urls] of by) {
      if (urls.length < 2) {continue}
      out.push({ type: 'metadata_duplicate', url: urls[0], key: `${field}:${v.slice(0, 200)}`, summary: `The same ${field} on ${urls.length} pages`, affected_urls: urls.slice(1, 51), evidence: { field, value: v.slice(0, 300) } })
    }
  }
  return out
}

/** Sitemap URLs robots.txt blocks for Googlebot. Pure. */
export function robotsIssues(robotsTxt: string | null, urls: string[]): TechIssue[] {
  return urls.filter((u) => {
    const x = new URL(u)
    return !robotsAllows(robotsTxt, 'Googlebot', x.pathname + x.search)
  }).map((u) => ({ type: 'robots_blocked' as const, url: u, summary: 'robots.txt blocks Googlebot from a page the sitemap lists' }))
}

export interface Hop { status: number; hops: string[] }

/** A link's result as an issue: 4xx / 5xx = broken, 2+ redirects = chain. Pure. */
export function linkIssue(target: string, result: Hop, linkedFrom: string[]): TechIssue | null {
  const from = linkedFrom.slice(0, 50)
  if (result.status === 0 || result.status >= 400) {
    return { type: 'broken_link', url: target, summary: `Link answers ${result.status || 'no response'}; linked from ${linkedFrom.length} page(s)`, affected_urls: from, evidence: { status: result.status, hops: result.hops } }
  }
  if (result.hops.length >= 2) {
    return { type: 'redirect_chain', url: target, summary: `Link goes through ${result.hops.length} redirects; linked from ${linkedFrom.length} page(s)`, affected_urls: from, evidence: { hops: result.hops } }
  }
  return null
}

/** A sitemap URL that fails or redirects. Pure. */
export function sitemapUrlIssue(url: string, result: Hop): TechIssue | null {
  if (result.status === 200 && result.hops.length === 0) {return null}
  const why = result.status >= 400 || result.status === 0 ? `answers ${result.status || 'no response'}` : result.hops.length ? `redirects to ${result.hops[result.hops.length - 1]}` : `answers ${result.status}`
  return { type: 'sitemap_bad_url', url, summary: `The sitemap lists this URL but it ${why}`, evidence: { status: result.status, hops: result.hops } }
}

// ── Fetching (our own site only) ─────────────────────────────────────────────

const MAX_HOPS = 5
const MAX_HTML = 3_000_000

async function getFollow(url: string, cfg: SeoConfig, wantBody: boolean): Promise<Hop & { body: string | null; type: string | null }> {
  const hops: string[] = []
  let cur = url
  for (let i = 0; i <= MAX_HOPS; i++) {
    let res: Response
    try {
      res = await fetch(cur, { redirect: 'manual', headers: { 'User-Agent': cfg.user_agent, Accept: 'text/html,application/xml;q=0.9,*/*;q=0.5' }, signal: AbortSignal.timeout(cfg.technical.timeout_ms) })
    } catch {
      return { status: 0, hops, body: null, type: null }
    }
    const loc = res.headers.get('location')
    if (res.status >= 300 && res.status < 400 && loc) {
      await res.body?.cancel()
      const next = new URL(loc, cur).toString()
      hops.push(next)
      cur = next
      continue
    }
    const type = res.headers.get('content-type')
    if (!wantBody || res.status !== 200) {
      await res.body?.cancel()
      return { status: res.status, hops, body: null, type }
    }
    const text = await res.text()
    return { status: res.status, hops, body: text.slice(0, MAX_HTML), type }
  }
  return { status: 0, hops, body: null, type: null }
}

async function pool<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) {
      const i = next++
      out[i] = await fn(items[i])
    }
  }))
  return out
}

async function sitemapUrls(cfg: SeoConfig): Promise<{ urls: string[]; error: string | null }> {
  const root = new URL('/sitemap.xml', cfg.site_url).toString()
  const first = await getFollow(root, cfg, true)
  if (first.status !== 200 || !first.body) {return { urls: [], error: `${root} answered ${first.status || 'no response'}` }}
  let parsed: ReturnType<typeof parseSitemap>
  try {
    parsed = parseSitemap(first.body)
  } catch (err) {
    return { urls: [], error: `${root} does not parse: ${(err as Error).message}` }
  }
  const urls: string[] = []
  if (parsed.kind === 'index') {
    for (const child of parsed.entries.slice(0, cfg.competitors.max_child_sitemaps)) {
      const r = await getFollow(child.loc, cfg, true)
      if (r.status !== 200 || !r.body) {return { urls, error: `${child.loc} answered ${r.status || 'no response'}` }}
      urls.push(...parseSitemap(r.body).entries.map((e) => e.loc))
    }
  } else {
    urls.push(...parsed.entries.map((e) => e.loc))
  }
  if (!urls.length) {return { urls, error: `${root} lists no URLs` }}
  return { urls: Array.from(new Set(urls)), error: null }
}

export interface TechResult { issues: TechIssue[]; checked_types: TechIssueType[]; pages_checked: number; links_checked: number; notes: string[] }

/**
 * The whole check. A check that could not run (the sitemap unreadable)
 * leaves its types out of checked_types, so their open issues are not
 * resolved by mistake.
 */
export async function runTechnicalCheck(cfg: SeoConfig): Promise<TechResult> {
  const t = cfg.technical
  const notes: string[] = []
  const issues: TechIssue[] = []
  const site = cfg.site_url

  const sm = await sitemapUrls(cfg)
  if (sm.error) {
    issues.push({ type: 'sitemap_error', url: new URL('/sitemap.xml', site).toString(), summary: sm.error })
    notes.push(`Sitemap: ${sm.error}`)
    return { issues, checked_types: ['sitemap_error'], pages_checked: 0, links_checked: 0, notes }
  }
  const urls = sm.urls.filter((u) => sameOrigin(u, site))
  const pages = urls.slice(0, t.max_pages)
  if (urls.length > pages.length) {notes.push(`Checked ${pages.length} of ${urls.length} sitemap URLs (technical.max_pages).`)}

  const robots = await getFollow(new URL('/robots.txt', site).toString(), cfg, true)
  if (robots.status === 200) {issues.push(...robotsIssues(robots.body, pages))}

  const facts: PageFacts[] = []
  const known = new Map<string, Hop>()
  await pool(pages, t.concurrency, async (u) => {
    const r = await getFollow(u, cfg, true)
    known.set(normalizeUrl(u, u) ?? u, { status: r.status, hops: r.hops })
    const bad = sitemapUrlIssue(u, r)
    if (bad) {issues.push(bad)}
    if (r.status === 200 && r.body && (r.type ?? '').includes('html')) {facts.push(analyzePage(u, r.body, site))}
  })
  for (const f of facts) {issues.push(...f.issues)}
  issues.push(...duplicateMetadata(facts))

  // Links: every internal target, with the pages linking to it.
  const linkedFrom = new Map<string, string[]>()
  for (const f of facts) {for (const l of f.links) {linkedFrom.set(l, [...(linkedFrom.get(l) ?? []), f.url])}}
  const targets = [...linkedFrom.keys()].filter((l) => !known.has(l))
  const toCheck = targets.slice(0, t.max_links)
  if (targets.length > toCheck.length) {notes.push(`Checked ${toCheck.length} of ${targets.length} internal links (technical.max_links).`)}
  await pool(toCheck, t.concurrency, async (l) => {
    known.set(l, await getFollow(l, cfg, false))
  })
  for (const [l, from] of linkedFrom) {
    const r = known.get(l)
    const issue = r ? linkIssue(l, r, from) : null
    if (issue) {issues.push(issue)}
  }
  // Over the cap the least severe go first: a dropped issue of a checked
  // type would be resolved by mistake, so a note says so.
  issues.sort((a, b) => SEVERITY_ORDER[TECH_ISSUE_TYPES[a.type].severity] - SEVERITY_ORDER[TECH_ISSUE_TYPES[b.type].severity])
  if (issues.length > TECH_MAX_ISSUES_PER_REPORT) {notes.push(`${issues.length} issues found; the ${TECH_MAX_ISSUES_PER_REPORT} most severe were reported.`)}
  const kept = issues.slice(0, TECH_MAX_ISSUES_PER_REPORT)
  const dropped = new Set(issues.slice(TECH_MAX_ISSUES_PER_REPORT).map((x) => x.type))
  return {
    issues: kept,
    checked_types: TECH_ISSUE_TYPE_LIST.filter((x) => (x !== 'robots_blocked' || robots.status === 200) && !dropped.has(x)),
    pages_checked: pages.length,
    links_checked: toCheck.length,
    notes,
  }
}
