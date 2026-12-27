// Agent 2 pure checks: npm run seo:check (no network, no model, no writes).
import assert from 'node:assert/strict'
import { checkTier1Values } from '../../src/lib/seo/values.ts'
import { DESCRIPTION_MAX, DESCRIPTION_TARGET_MAX, DESCRIPTION_TARGET_MIN, TITLE_MAX, TITLE_TARGET_MAX, TITLE_TARGET_MIN } from '../../src/lib/seo/limits.ts'
import { measureVerdict, measureWindows, scoredDownKinds } from '../../src/lib/seo/measure.ts'
import { seoConfigSchema } from '../lib/config.ts'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parse } from 'yaml'
import { AGENTS_DIR } from '../lib/env.ts'
import {
  budgetGate, contentLikeUrl, daysToPull, detectCandidates, expectedCtr, extractMeta, isTechTrend, isoWeek, karachiWeekday,
  parseFeed, parseSitemap, parseTrends, pathFromUrl, pickMode, robotsAllows, robotsSitemaps, tier1KindsFor, totals, webSearchesLeft,
  coveredClusters, tier1BlockedPaths, type GscRow,
} from './rules.ts'
import { verifiedFor } from './types.ts'
import { analyzePage, duplicateMetadata, linkIssue, robotsIssues, sitemapUrlIssue } from './technical.ts'
import { checkOAuthScopes, GOOGLE_READONLY_SCOPES, googleCredsFromEnv, shouldFallBack } from './google-auth.ts'
import { Google, GoogleError } from './google.ts'
import { estimateItem, Ledger, SCHEMA_OVERHEAD_TOKENS, WEB_SEARCH_PROMPT_TOKENS } from '../lib/ledger.ts'
import { ApiError, type AdminApi } from '../lib/api.ts'
import { estimateUsd } from '../../src/lib/costs/prices.ts'

let passed = 0
function check(name: string, fn: () => void) {
  fn()
  passed++
  console.log(`PASS  ${name}`)
}

const SITE = 'https://infoishai.com'

check('config.yaml parses and stays inside the hard limits', () => {
  const cfg = seoConfigSchema.parse(parse(readFileSync(join(AGENTS_DIR, 'seo', 'config.yaml'), 'utf8')))
  assert.ok(cfg.budget.own_monthly_usd <= 8)
  assert.ok(cfg.budget.pause_at_pct <= 90)
  assert.ok(cfg.web_search.per_run <= 20)
  // A config asking for more is refused, not clamped silently.
  assert.equal(seoConfigSchema.safeParse({ ...cfg, budget: { ...cfg.budget, own_monthly_usd: 20 } }).success, false)
  assert.equal(seoConfigSchema.safeParse({ ...cfg, web_search: { per_run: 50 } }).success, false)
})

check('schedule: Monday measure, Thursday plan, Karachi time', () => {
  assert.equal(karachiWeekday(new Date('2026-12-27T20:00:00Z')), 1) // Sunday 20:00 UTC = Monday 01:00 PKT
  assert.equal(pickMode(new Date('2026-12-28T01:00:00Z'), {}), 'measure')
  assert.equal(pickMode(new Date('2026-12-31T01:00:00Z'), {}), 'plan')
  assert.equal(pickMode(new Date('2026-12-29T01:00:00Z'), {}), null)
  assert.equal(pickMode(new Date('2026-12-29T01:00:00Z'), { plan: true }), 'plan')
  assert.equal(isoWeek(new Date('2026-12-28T00:00:00Z')), '2026-W53')
  assert.equal(isoWeek(new Date('2027-01-04T00:00:00Z')), '2027-W01')
})

check('days to pull: backfill, then from the last day minus repull, never past the lag', () => {
  const now = new Date('2026-12-26T06:00:00Z')
  const first = daysToPull(null, now, { lagDays: 3, firstRunDays: 90, repullDays: 2, maxDays: 95 })
  assert.equal(first.length, 90)
  assert.equal(first[first.length - 1], '2026-12-23')
  const next = daysToPull('2026-12-20', now, { lagDays: 3, firstRunDays: 90, repullDays: 2, maxDays: 95 })
  assert.deepEqual(next, ['2026-12-19', '2026-12-20', '2026-12-21', '2026-12-22', '2026-12-23'])
  assert.deepEqual(daysToPull('2026-12-23', now, { lagDays: 3, firstRunDays: 90, repullDays: 0, maxDays: 95 }), [])
})

check('budget: shared pause at 90%, own cap $8, web searches never past 20 a month', () => {
  assert.equal(budgetGate({ sharedPct: 89, pauseAtPct: 90, seoSpentUsd: 1, runCostUsd: 0.5, ownCapUsd: 8 }).ok, true)
  assert.equal(budgetGate({ sharedPct: 90, pauseAtPct: 90, seoSpentUsd: 0, runCostUsd: 0, ownCapUsd: 8 }).ok, false)
  assert.equal(budgetGate({ sharedPct: 10, pauseAtPct: 90, seoSpentUsd: 7.6, runCostUsd: 0.4, ownCapUsd: 8 }).ok, false)
  assert.equal(webSearchesLeft(0, 20, 5), 5)
  assert.equal(webSearchesLeft(18, 20, 5), 2)
  assert.equal(webSearchesLeft(25, 20, 5), 0)
})

check('paths from GSC URLs', () => {
  assert.equal(pathFromUrl('https://infoishai.com/', SITE), '/')
  assert.equal(pathFromUrl('https://www.infoishai.com/blog/x/?utm=1#a', SITE), '/blog/x')
  assert.equal(pathFromUrl('https://other.com/blog/x', SITE), null)
})

const row = (query: string, page: string, clicks: number, impressions: number, position: number): GscRow =>
  ({ query, page: `${SITE}${page}`, clicks, impressions, ctr: impressions ? clicks / impressions : 0, position })

check('detection: striking distance, low CTR, split queries, decay; only allowed paths', () => {
  const cur = [
    row('tech influencers usa', '/influencers/usa', 4, 400, 8.2),
    row('b2b influencer marketing', '/blog/a', 1, 600, 3.1),
    row('saas creators', '/blog/a', 5, 100, 4),
    row('saas creators', '/blog/b', 3, 80, 6),
    row('not ours', '/admin/x', 0, 900, 9),
  ]
  const prev = [row('old', '/blog/c', 60, 900, 5)]
  const allowed = (p: string) => p.startsWith('/blog/') || p.startsWith('/influencers/')
  const c = detectCandidates(cur, prev, { siteUrl: SITE, minImpressions: 30, decayShare: 0.3, decayMinClicks: 20, maxCandidates: 40, allowed })
  const types = (t: string) => c.filter((x) => x.type === t).map((x) => x.path)
  assert.ok(types('striking').includes('/influencers/usa'))
  assert.ok(types('low_ctr').includes('/blog/a'))
  assert.deepEqual(types('cannibal'), ['/blog/b'])
  assert.deepEqual(types('decay'), ['/blog/c'])
  assert.ok(!c.some((x) => x.path === '/admin/x'))
  assert.deepEqual(c.map((x) => x.id), c.map((_, i) => i + 1))
  assert.ok(expectedCtr(1) > expectedCtr(10))
})

check('Tier 1 kinds: FAQ and links only on blog posts', () => {
  assert.deepEqual(tier1KindsFor('/pricing'), ['title', 'description'])
  assert.ok(tier1KindsFor('/blog/x').includes('faq'))
})

check('totals weight position by impressions', () => {
  assert.deepEqual(totals([{ clicks: 1, impressions: 100, position: 2 }, { clicks: 3, impressions: 300, position: 10 }]), { clicks: 4, impressions: 400, ctr: 0.01, position: 8 })
})

check('measurement: windows and v4.1 verdicts', () => {
  const w = measureWindows('2026-11-01T10:00:00Z')
  assert.deepEqual(w.before, { from: '2026-10-04', to: '2026-10-31' })
  assert.deepEqual(w.after, { from: '2026-11-02', to: '2026-11-29' })
  const w2 = measureWindows('2026-11-01T10:00:00Z', 28, 2)
  assert.deepEqual(w2.before, w.before)
  assert.deepEqual(w2.after, { from: '2026-11-30', to: '2026-12-27' })
  const t = (clicks: number, impressions: number, position = 8) => ({ clicks, impressions, ctr: impressions ? clicks / impressions : 0, position })
  const v = (before: ReturnType<typeof t>, after: ReturnType<typeof t>, extra = {}) => measureVerdict({ before, after, ...extra }).verdict
  assert.equal(v(t(20, 1000), t(30, 1000)), 'keep')
  assert.equal(v(t(30, 1000), t(20, 1000)), 'rollback') // fewer clicks, lower CTR
  assert.equal(v(t(30, 1000), t(20, 500)), 'watch') // fewer clicks, CTR up: impressions fell
  assert.equal(v(t(20, 1000), t(21, 1000)), 'watch')
  assert.equal(v(t(1, 20), t(4, 30)), 'inconclusive') // too little data
  assert.equal(v(t(3, 1000), t(4, 400)), 'keep') // CTR 0.3% to 1% at a stable position
  assert.equal(v(t(3, 1000, 8), t(4, 400, 4)), 'watch') // CTR up but the position moved: not CTR alone
  assert.equal(v(t(20, 1000), t(26, 1000), { overlaps: ['site note 2026-11-10: outage'] }), 'inconclusive')
  assert.equal(v(t(20, 1000, 8), t(40, 1000, 7), { overlaps: ['another change'] }), 'keep') // large and consistent
  assert.equal(v(t(20, 1000), t(30, 1000), { missingDays: { before: 0, after: 3 } }), 'inconclusive')
  assert.equal(v(t(20, 1000), t(20, 1000), { signupsBefore: 1, signupsAfter: 4 }), 'keep')
})

check('measurement: kinds scored down by results or rejections', () => {
  const s = (kind: string, o: Partial<{ keep: number; rollback: number; approved: number; rejected: number }>) => ({ kind, keep: 0, watch: 0, rollback: 0, inconclusive: 0, approved: 0, rejected: 0, ...o })
  assert.deepEqual(scoredDownKinds([s('title', { rollback: 2, keep: 1 }), s('faq', { rollback: 2, keep: 2 })]).map((k) => k.kind), ['title'])
  assert.deepEqual(scoredDownKinds([s('description', { rejected: 3, approved: 2 }), s('internal_links', { rejected: 2 })]).map((k) => k.kind), ['description'])
})

check('robots.txt: own group first, longest rule wins, Allow on a tie, wildcards', () => {
  const txt = [
    'User-agent: *', 'Disallow: /private', 'Allow: /private/ok', 'Disallow: /*.pdf$',
    '', 'User-agent: InfoishaiSEOBot', 'Disallow: /blog/drafts', '',
    'Sitemap: https://x.com/sitemap_index.xml',
  ].join('\n')
  const ua = 'InfoishaiSEOBot/1.0 (+https://infoishai.com)'
  assert.equal(robotsAllows(txt, ua, '/private/x'), true) // our group has no /private rule
  assert.equal(robotsAllows(txt, ua, '/blog/drafts/a'), false)
  assert.equal(robotsAllows(txt, 'OtherBot', '/private/x'), false)
  assert.equal(robotsAllows(txt, 'OtherBot', '/private/ok/y'), true)
  assert.equal(robotsAllows(txt, 'OtherBot', '/a/file.pdf'), false)
  assert.equal(robotsAllows(txt, 'OtherBot', '/a/file.pdf?x'), true)
  assert.equal(robotsAllows(null, ua, '/anything'), true)
  assert.equal(robotsAllows('User-agent: *\nDisallow: /', ua, '/sitemap.xml'), false)
  assert.deepEqual(robotsSitemaps(txt), ['https://x.com/sitemap_index.xml'])
})

check('sitemaps, feeds, trends', () => {
  const idx = parseSitemap('<sitemapindex><sitemap><loc>https://x.com/post-sitemap.xml</loc></sitemap></sitemapindex>')
  assert.equal(idx.kind, 'index')
  const set = parseSitemap('<urlset><url><loc>https://x.com/a</loc><lastmod>2026-12-01</lastmod></url><url><loc>/bad</loc></url></urlset>')
  assert.deepEqual(set.entries, [{ loc: 'https://x.com/a', lastmod: '2026-12-01' }])
  assert.equal(parseFeed('<rss><item><title><![CDATA[A &amp; B]]></title><link>https://x.com/p</link></item></rss>')[0].title, 'A & B')
  assert.equal(parseFeed('<feed><entry><title>T</title><link href="https://x.com/e"/></entry></feed>')[0].url, 'https://x.com/e')
  const trends = parseTrends('<rss><item><title>openai gpt-6</title><ht:approx_traffic>200K+</ht:approx_traffic></item><item><title>football final</title></item></rss>')
  const words = ['ai', 'openai', 'gpt']
  assert.equal(trends.length, 2)
  assert.equal(isTechTrend(trends[0], words), true)
  assert.equal(isTechTrend(trends[1], words), false)
  assert.equal(isTechTrend({ title: 'maine weather', news: [] }, words), false) // "ai" inside a word is not AI
  assert.equal(contentLikeUrl('https://x.com/blog/tech-creators'), true)
  assert.equal(contentLikeUrl('https://x.com/tag/ai'), false)
  assert.equal(contentLikeUrl('https://x.com/'), false)
})

check('our page meta', () => {
  const m = extractMeta('<html><head><title>Tech Influencers in the USA | Infoishai</title><meta content="Find &amp; hire" name="description"></head></html>')
  assert.deepEqual(m, { title: 'Tech Influencers in the USA | Infoishai', description: 'Find & hire' })
})

check('Tier 1 values the agent sends are checked before the API sees them', () => {
  assert.equal(checkTier1Values('title', { title: 'Tech influencers in the USA for B2B brands | Infoishai' }).ok, true)
  assert.equal(checkTier1Values('title', { title: 'You can find tech influencers here | Infoishai' }).ok, false) // banned word
  assert.equal(checkTier1Values('description', { description: 'Free marketplace for brands and creators, no fees at all, ever.' }).ok, false) // pricing = Tier 3
})

check('verified creators for a page candidate', () => {
  const c = { public: 30, verified: 12, by_country: { US: { public: 20, verified: 11 } }, by_niche: { AI: { public: 5, verified: 3 } }, by_country_niche: [{ country: 'US', niche: 'AI', public: 4, verified: 2 }] }
  assert.equal(verifiedFor(c, 'US', null), 11)
  assert.equal(verifiedFor(c, 'US', 'AI'), 2)
  assert.equal(verifiedFor(c, null, 'AI'), 3)
  assert.equal(verifiedFor(c, 'GB', null), 0)
})

// Technical monitoring (v4.1 gate: simulate broken link, schema error,
// canonical mismatch, noindex, sitemap error; detection only).
const page = (head: string, body = '') => `<html><head>${head}</head><body>${body}</body></html>`
const okHead = '<title>Find tech creators | Infoishai</title><meta property="og:title" content="x"><meta property="og:image" content="https://infoishai.com/og.png"><link rel="canonical" href="https://infoishai.com/creators">'

check('technical: a clean page has no issues and its internal links are collected', () => {
  const f = analyzePage('https://infoishai.com/creators', page(okHead, '<a href="/pricing">p</a> <a href="https://infoishai.com/blog/x#top">b</a> <a href="https://youtube.com/x">y</a> <a href="mailto:a@b.c">m</a>'), SITE)
  assert.deepEqual(f.issues, [])
  assert.deepEqual(f.links.sort(), ['https://infoishai.com/blog/x', 'https://infoishai.com/pricing'])
  assert.equal(f.title, 'Find tech creators | Infoishai')
})

check('technical: noindex and a canonical to another URL are found', () => {
  const f = analyzePage('https://infoishai.com/pricing', page('<meta name="robots" content="noindex, follow"><link rel="canonical" href="https://infoishai.com/">' + okHead.replace(/<link[^>]+>/, '')), SITE)
  const types = f.issues.map((i) => i.type).sort()
  assert.deepEqual(types, ['canonical_mismatch', 'noindex'])
  assert.ok(f.issues.find((i) => i.type === 'canonical_mismatch')?.summary.includes('https://infoishai.com/'))
  // A trailing slash or the same URL is not a mismatch.
  assert.equal(analyzePage('https://infoishai.com/creators/', page(okHead), SITE).issues.length, 0)
})

check('technical: broken JSON-LD, missing @context / @type are schema errors; a valid @graph passes', () => {
  const ld = (j: string) => `<script type="application/ld+json">${j}</script>`
  const f = analyzePage('https://infoishai.com/creators', page(okHead + ld('{"@context":"https://schema.org",') + ld('{"@type":"Organization"}') + ld('{"@context":"https://schema.org","name":"x"}')), SITE)
  assert.deepEqual(f.issues.map((i) => i.key).sort(), ['context:1', 'parse:0', 'type:2'])
  const g = analyzePage('https://infoishai.com/creators', page(okHead + ld('{"@context":"https://schema.org","@graph":[{"@type":"Organization"},{"@type":"WebSite"}]}') + ld('[{"@context":"https://schema.org","@type":"FAQPage"}]')), SITE)
  assert.deepEqual(g.issues, [])
})

check('technical: long titles, missing Open Graph, duplicate metadata', () => {
  const f = analyzePage('https://infoishai.com/a', page('<title>' + 'x'.repeat(70) + '</title>'), SITE)
  assert.deepEqual(f.issues.map((i) => i.type).sort(), ['og_missing', 'title_truncation'])
  const d = duplicateMetadata([
    { url: 'https://infoishai.com/a', title: 'Same', description: 'One' },
    { url: 'https://infoishai.com/b', title: 'same ', description: 'Two' },
    { url: 'https://infoishai.com/c', title: 'Other', description: null },
  ])
  assert.equal(d.length, 1)
  assert.deepEqual(d[0].affected_urls, ['https://infoishai.com/b'])
})

check('technical: pricing wording that breaks the approved lines is found, other platforms are not', () => {
  const bad = analyzePage('https://infoishai.com/creators', page(okHead, '<p>Infoishai has no platform fees.</p><p>We charge a 15% fee on managed campaigns.</p><p>Our funds sit in escrow.</p>'), SITE)
  assert.deepEqual(bad.issues.map((i) => i.key?.split(':')[0]).sort(), ['escrow', 'fee_percent', 'no_platform_fees'])
  const good = analyzePage('https://infoishai.com/creators', page(okHead, '<p>The Infoishai marketplace is free for brands and creators. When Infoishai runs a campaign for you, brands pay a 10% fee ($100 minimum) and creators pay 10% of their fee.</p><p>Upwork takes a 20% fee.</p><script>var x="no platform fees"</script>'), SITE)
  assert.deepEqual(good.issues, [])
})

check('technical: broken links, redirect chains, bad sitemap URLs, robots blocks', () => {
  assert.equal(linkIssue('https://infoishai.com/gone', { status: 404, hops: [] }, ['https://infoishai.com/a'])?.type, 'broken_link')
  assert.equal(linkIssue('https://infoishai.com/x', { status: 0, hops: [] }, [])?.type, 'broken_link')
  assert.equal(linkIssue('https://infoishai.com/old', { status: 200, hops: ['https://infoishai.com/mid', 'https://infoishai.com/new'] }, [])?.type, 'redirect_chain')
  assert.equal(linkIssue('https://infoishai.com/one', { status: 200, hops: ['https://infoishai.com/new'] }, []), null)
  assert.equal(linkIssue('https://infoishai.com/ok', { status: 200, hops: [] }, []), null)
  assert.equal(sitemapUrlIssue('https://infoishai.com/x', { status: 500, hops: [] })?.type, 'sitemap_bad_url')
  assert.ok(sitemapUrlIssue('https://infoishai.com/x', { status: 200, hops: ['https://infoishai.com/y'] })?.summary.includes('redirects'))
  assert.equal(sitemapUrlIssue('https://infoishai.com/x', { status: 200, hops: [] }), null)
  const r = robotsIssues('User-agent: *\nDisallow: /admin\nDisallow: /pricing\n', ['https://infoishai.com/pricing', 'https://infoishai.com/creators'])
  assert.deepEqual(r.map((x) => x.url), ['https://infoishai.com/pricing'])
  assert.deepEqual(robotsIssues(null, ['https://infoishai.com/pricing']), [])
})

const SA = JSON.stringify({ type: 'service_account', client_email: 'x@p.iam.gserviceaccount.com', private_key: 'k' })
const OAUTH = { GOOGLE_OAUTH_CLIENT_ID: 'id', GOOGLE_OAUTH_CLIENT_SECRET: 'secret', GOOGLE_OAUTH_REFRESH_TOKEN: 'rt' }

check('google auth: service account, OAuth, both, neither, half set', () => {
  const sa = googleCredsFromEnv({ GOOGLE_SERVICE_ACCOUNT_JSON: SA })
  assert.equal(sa.serviceAccount?.type, 'service_account')
  assert.equal(sa.oauth, null)
  const oa = googleCredsFromEnv(OAUTH)
  assert.equal(oa.serviceAccount, null)
  assert.deepEqual(oa.oauth, { clientId: 'id', clientSecret: 'secret', refreshToken: 'rt' })
  const both = googleCredsFromEnv({ GOOGLE_SERVICE_ACCOUNT_JSON: SA, ...OAUTH })
  assert.ok(both.serviceAccount && both.oauth)
  assert.throws(() => googleCredsFromEnv({}), /No Google credentials/)
  assert.throws(() => googleCredsFromEnv({ GOOGLE_SERVICE_ACCOUNT_JSON: '  ', GOOGLE_OAUTH_CLIENT_ID: 'id' }), /half set: missing GOOGLE_OAUTH_CLIENT_SECRET, GOOGLE_OAUTH_REFRESH_TOKEN/)
  assert.throws(() => googleCredsFromEnv({ GOOGLE_SERVICE_ACCOUNT_JSON: '{nope' }), /not valid JSON/)
  assert.throws(() => googleCredsFromEnv({ GOOGLE_SERVICE_ACCOUNT_JSON: '{"type":"authorized_user"}' }), /not a service account key/)
  // Error messages never carry a value.
  try { googleCredsFromEnv({ GOOGLE_OAUTH_CLIENT_ID: 'id', GOOGLE_OAUTH_REFRESH_TOKEN: 'rt-secret' }) } catch (e) { assert.ok(!String(e).includes('rt-secret')) }
})

check('google auth: read-only scopes only, 401 / 403 falls back', () => {
  assert.deepEqual(checkOAuthScopes([...GOOGLE_READONLY_SCOPES]), { extra: [], missing: [] })
  assert.deepEqual(checkOAuthScopes([...GOOGLE_READONLY_SCOPES, 'openid', 'https://www.googleapis.com/auth/userinfo.email']).extra, [])
  assert.deepEqual(checkOAuthScopes([...GOOGLE_READONLY_SCOPES, 'https://www.googleapis.com/auth/webmasters']).extra, ['https://www.googleapis.com/auth/webmasters'])
  assert.deepEqual(checkOAuthScopes(['https://www.googleapis.com/auth/analytics.readonly']).missing, ['https://www.googleapis.com/auth/webmasters.readonly'])
  assert.ok(GOOGLE_READONLY_SCOPES.every((s) => s.endsWith('.readonly')))
  assert.equal(shouldFallBack(403), true)
  assert.equal(shouldFallBack(401), true)
  assert.equal(shouldFallBack(400), false)
  assert.equal(shouldFallBack(429), false)
  assert.equal(new Google(googleCredsFromEnv({ GOOGLE_SERVICE_ACCOUNT_JSON: SA, ...OAUTH }), 'sc-domain:x', '1').authMode, 'service_account')
  assert.equal(new Google(googleCredsFromEnv(OAUTH), 'sc-domain:x', '1').authMode, 'oauth')
})

{
  // The fallback itself, with a fake fetch: the service account gets 403, OAuth gets the data.
  type Stub = { serviceAuth: { getAccessToken: () => Promise<string> }; oauthToken: () => Promise<string> }
  const realFetch = globalThis.fetch
  const seen: string[] = []
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    const auth = String((init.headers as Record<string, string>).Authorization)
    seen.push(auth)
    return auth === 'Bearer oa'
      ? new Response(JSON.stringify({ rows: [{ clicks: 3, impressions: 10, ctr: 0.3, position: 4 }] }), { status: 200 })
      : new Response(JSON.stringify({ error: { message: 'User does not have sufficient permission' } }), { status: 403 })
  }) as typeof fetch
  const make = (env: Record<string, string>) => {
    const g = new Google(googleCredsFromEnv(env), 'sc-domain:x', '1')
    ;(g as unknown as Stub).serviceAuth = { getAccessToken: async () => 'sa' }
    ;(g as unknown as Stub).oauthToken = async () => 'oa'
    return g
  }
  try {
    const g = make({ GOOGLE_SERVICE_ACCOUNT_JSON: SA, ...OAUTH })
    const r = await g.gscPageTotals('https://infoishai.com/', '2026-12-01', '2026-12-28')
    assert.equal(r.clicks, 3)
    assert.equal(g.authMode, 'oauth')
    assert.deepEqual(seen, ['Bearer sa', 'Bearer oa'])
    seen.length = 0
    await g.gscPageTotals('https://infoishai.com/', '2026-12-01', '2026-12-28')
    assert.deepEqual(seen, ['Bearer oa'], 'stays on OAuth for the rest of the run')
    const only = make({ GOOGLE_SERVICE_ACCOUNT_JSON: SA })
    await assert.rejects(only.gscPageTotals('https://infoishai.com/', '2026-12-01', '2026-12-28'), (e) => e instanceof GoogleError && e.status === 403)
    passed++
    console.log('PASS  google auth: a 403 for the service account switches to OAuth for the rest of the run')
  } finally {
    globalThis.fetch = realFetch
  }
}

check('inventory: blocked pages and covered clusters for the runner', () => {
  const r = (o: Record<string, unknown>) => ({ path: '/blog/a', source: 'blog_post', cluster: 'Rates', status: 'keep', is_primary: false, indexable: true, competing_path: null, ...o })
  assert.deepEqual(tier1BlockedPaths([r({}), r({ path: '/m', status: 'merge' }), r({ path: '/c', competing_path: '/blog/a' })]), ['/m', '/c'])
  assert.deepEqual(coveredClusters([r({}), r({ path: '/blog/p', cluster: 'rates', is_primary: true }), r({ path: '/d', source: 'draft', cluster: 'x' }), r({ path: '/n', cluster: 'y', indexable: false })]),
    [{ cluster: 'rates', page: '/blog/p' }])
})

check('prompt: title and description targets match the limits and the technical scan', () => {
  const prompt = readFileSync(join(AGENTS_DIR, 'seo', 'prompt.md'), 'utf8')
  assert.ok(prompt.includes(`Aim for ${TITLE_TARGET_MIN} to ${TITLE_TARGET_MAX} characters`))
  assert.ok(prompt.includes(`Aim for ${DESCRIPTION_TARGET_MIN} to ${DESCRIPTION_TARGET_MAX} characters`))
  assert.ok(TITLE_TARGET_MAX < TITLE_MAX && DESCRIPTION_TARGET_MAX <= DESCRIPTION_MAX)
  // A 61-character title passes the hard limit but the scan flags it.
  const t61 = 'x'.repeat(61)
  assert.ok(analyzePage('https://infoishai.com/x', `<html><head><title>${t61}</title></head></html>`, 'https://infoishai.com').issues.some((i) => i.type === 'title_truncation'))
  assert.ok(!analyzePage('https://infoishai.com/x', `<html><head><title>${'x'.repeat(60)}</title></head></html>`, 'https://infoishai.com').issues.some((i) => i.type === 'title_truncation'))
})

check('cost ledger: estimates from text sizes, web searches add their worst case', () => {
  const e = estimateItem({ model: 'claude-sonnet-5-5', systemChars: 25_000, userChars: 5000, maxTokens: 3000, batch: true })
  assert.equal(e.prompt_tokens, 10_000 + 2000 + SCHEMA_OVERHEAD_TOKENS)
  assert.equal(e.max_output_tokens, 3000)
  assert.equal(e.batch, true)
  const s = estimateItem({ model: 'claude-sonnet-5-5', systemChars: 0, userChars: 0, maxTokens: 2000, webSearches: 1 })
  assert.equal(s.prompt_tokens, SCHEMA_OVERHEAD_TOKENS + WEB_SEARCH_PROMPT_TOKENS)
  assert.ok((estimateUsd([s]) ?? 0) >= 0.01)
  // No prices in any agent config: one versioned table (src/lib/costs/prices.ts).
  for (const a of ['seo', 'outreach', 'briefing']) {
    const raw = parse(readFileSync(join(AGENTS_DIR, a, 'config.yaml'), 'utf8')) as Record<string, unknown>
    assert.equal(raw.prices_per_mtok, undefined, a)
  }
})

// The Ledger against a fake API: reserve / defer / before the migration.
{
  const calls: string[] = []
  const fake = (answer: () => unknown) => ({
    reserveCost: async (b: { step: string }) => { calls.push(`reserve ${b.step}`); return answer() },
    settleCost: async (id: string) => { calls.push(`settle ${id}`); return { settled: { ok: true, already: false } } },
  }) as unknown as AdminApi
  const ok = new Ledger(fake(() => ({ reservation: { ok: true, id: 'r1', estimated_usd: 0.1 } })), 'seo', () => 'run1', true)
  const r1 = await ok.reserve('plan', [])
  assert.deepEqual(r1, { ok: true, id: 'r1' })
  await ok.settle('r1', [])
  assert.deepEqual(calls, ['reserve plan', 'settle r1'])
  const deferred = new Ledger(fake(() => ({ reservation: { ok: false, id: 'r2', code: 'lane_cap', reason: 'SEO full' } })), 'seo', () => null, true)
  const r2 = await deferred.reserve('plan', [])
  assert.equal(r2.ok, false)
  assert.equal(deferred.deferred, 1)
  const before = new Ledger(fake(() => { throw new ApiError(409, 'x', { code: 'cost_migration_needed' }) }), 'seo', () => null, true)
  assert.deepEqual(await before.reserve('plan', []), { ok: true, id: null })
  assert.equal(before.enabled, false)
  const down = new Ledger(fake(() => { throw new ApiError(500, 'x', null) }), 'seo', () => null, true)
  assert.equal((await down.reserve('plan', [])).ok, false)
  const off = new Ledger(fake(() => { throw new Error('never called') }), 'seo', () => null, false)
  assert.deepEqual(await off.reserve('plan', []), { ok: true, id: null })
  passed++
  console.log('PASS  cost ledger: reserve goes ahead, defers, can\'t reserve = defer, and works before the migration')
}

console.log(`\n${passed} passed`)
