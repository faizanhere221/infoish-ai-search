import { gunzipSync } from 'node:zlib'
import type { SeoConfig } from '../lib/config.ts'
import { extractMeta, isTechTrend, parseFeed, parseSitemap, parseTrends, robotsAllows, robotsSitemaps } from './rules.ts'
import type { SeoContext } from './types.ts'

// Public pages only: competitors' sitemaps / RSS, Google Trending Now RSS
// and our own pages. robots.txt is read first on every host and obeyed;
// a robots.txt that fails with 5xx or a timeout means skip the host.
// Never Google search results, never pytrends, never a search API.

const MAX_BYTES = 10_000_000

export async function fetchText(url: string, cfg: SeoConfig): Promise<{ status: number; text: string | null }> {
  const res = await fetch(url, {
    headers: { 'User-Agent': cfg.user_agent, Accept: 'application/xml,text/xml,application/rss+xml,text/html;q=0.8,*/*;q=0.5' },
    redirect: 'follow',
    signal: AbortSignal.timeout(cfg.competitors.timeout_ms),
  })
  if (!res.ok) {return { status: res.status, text: null }}
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.length > MAX_BYTES) {throw new Error(`${url}: larger than ${MAX_BYTES / 1_000_000} MB`)}
  const gz = buf[0] === 0x1f && buf[1] === 0x8b
  return { status: res.status, text: (gz ? gunzipSync(buf) : buf).toString('utf8') }
}

const robotsCache = new Map<string, string | null>()

/** robots.txt for the URL's origin: text, null when there is none (404 etc.); throws when it can't be read. */
async function robotsFor(url: string, cfg: SeoConfig): Promise<string | null> {
  const origin = new URL(url).origin
  if (robotsCache.has(origin)) {return robotsCache.get(origin) ?? null}
  const r = await fetchText(`${origin}/robots.txt`, cfg)
  if (r.status >= 500) {throw new Error(`${origin}/robots.txt answered ${r.status}`)}
  robotsCache.set(origin, r.text)
  return r.text
}

export async function allowed(url: string, cfg: SeoConfig): Promise<boolean> {
  const u = new URL(url)
  return robotsAllows(await robotsFor(url, cfg), cfg.user_agent, u.pathname + u.search)
}

export interface CompetitorPage { url: string; source: 'sitemap' | 'rss'; title: string | null; lastmod: string | null }

/** A competitor's public URLs from its sitemap(s) and RSS feed. */
export async function collectCompetitor(c: SeoContext['competitors'][number], cfg: SeoConfig): Promise<{ pages: CompetitorPage[]; skipped: string[] }> {
  const origin = `https://${c.domain}`
  const robots = await robotsFor(origin, cfg)
  const skipped: string[] = []
  const pages = new Map<string, CompetitorPage>()
  const add = (p: CompetitorPage) => {
    if (pages.size < cfg.competitors.max_urls && !pages.has(p.url)) {pages.set(p.url, p)}
  }

  const roots = c.sitemap_url ? [c.sitemap_url] : robotsSitemaps(robots).slice(0, 3)
  if (roots.length === 0) {roots.push(`${origin}/sitemap.xml`)}
  const queue = [...roots]
  let childFetches = 0
  while (queue.length && pages.size < cfg.competitors.max_urls) {
    const url = queue.shift() as string
    if (!(await allowed(url, cfg))) {
      skipped.push(`${url} (robots.txt)`)
      continue
    }
    const r = await fetchText(url, cfg)
    if (!r.text) {
      skipped.push(`${url} (${r.status})`)
      continue
    }
    const sm = parseSitemap(r.text)
    if (sm.kind === 'index') {
      // Content sitemaps first (posts, blog, guides), then the rest.
      const kids = sm.entries.map((e) => e.loc).sort((a, b) => Number(/post|blog|article|guide|resource|learn/i.test(b)) - Number(/post|blog|article|guide|resource|learn/i.test(a)))
      for (const k of kids) {
        if (childFetches >= cfg.competitors.max_child_sitemaps) {break}
        childFetches++
        queue.push(k)
      }
      continue
    }
    for (const e of sm.entries) {add({ url: e.loc, source: 'sitemap', title: null, lastmod: e.lastmod })}
  }

  if (c.rss_url) {
    if (await allowed(c.rss_url, cfg)) {
      const r = await fetchText(c.rss_url, cfg)
      if (r.text) {for (const i of parseFeed(r.text)) {add({ url: i.url, source: 'rss', title: i.title, lastmod: i.date })}}
      else {skipped.push(`${c.rss_url} (${r.status})`)}
    } else {
      skipped.push(`${c.rss_url} (robots.txt)`)
    }
  }
  return { pages: Array.from(pages.values()), skipped }
}

/** AI / tech topics from Google Trending Now RSS, per country. */
export async function techTrends(cfg: SeoConfig): Promise<{ geo: string; title: string; traffic: string | null; news: string[] }[]> {
  const out: { geo: string; title: string; traffic: string | null; news: string[] }[] = []
  for (const geo of cfg.trends.geos) {
    const url = `https://trends.google.com/trending/rss?geo=${geo}`
    try {
      if (!(await allowed(url, cfg))) {continue}
      const r = await fetchText(url, cfg)
      if (!r.text) {continue}
      for (const t of parseTrends(r.text)) {
        if (isTechTrend(t, cfg.trends.tech_words)) {out.push({ geo, ...t })}
      }
    } catch {
      // A trends feed that fails is skipped; the plan runs without it.
    }
  }
  return out
}

/** The live <title> and meta description of one of our pages (Tier 1 "before"). */
export async function ourPageMeta(path: string, cfg: SeoConfig): Promise<{ title: string | null; description: string | null }> {
  const r = await fetchText(new URL(path, cfg.site_url).toString(), cfg)
  return r.text ? extractMeta(r.text) : { title: null, description: null }
}
