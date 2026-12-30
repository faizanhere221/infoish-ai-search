#!/usr/bin/env node
// YC directory backfill for the brand list "yc" (schema 25, brand signals).
//
// For every non-deleted brand on the yc list with no extra.yc_url and no YC
// signal yet, reads https://www.ycombinator.com/companies/<slug> (slug from the
// company name without its "(YC ...)" part, ycSlug() in brand-signals.ts) and
// keeps it ONLY when the page loads and the website it lists is the brand's
// own domain (domainsMatch()). Everything else is skipped and listed with the
// reason. Slugs tried (ycSlugCandidates()): the company name's, then the
// brand domain's name; a page counts only when its website matches, so a
// wrong slug is never saved.
//
// Read-only and gentle: one request at a time, PACE_MS apart (default 2 s),
// robots.txt allows /companies/<slug>. From the page only company.website,
// company.slug and company.batch are read; founders and the rest are never
// stored.
//
//   node scripts/yc-backfill.mjs               dry run: fetches, writes nothing, saves the results file
//   node scripts/yc-backfill.mjs --commit      writes the matches from the results file (fetched in the
//                                              last 24 h), or fetches first when there is none
//   --results=<path>  results file (default: <os tmp>/infoishai-yc-backfill.json)
//   --limit=<n>       only the first n brands (testing)
//   --retry           re-check only the brands the results file skipped for
//                     "no YC page" or a failed fetch, and merge the answers
//
// Writes (--commit, after supabase/outreach_brand_signals_migration.sql):
// extra.yc_url on the brand (only when empty) and one yc signal through
// outreach_brand_signal_add() (added_via backfill, source = the YC page,
// seen_on = the day it was fetched, detail.batch). Reads SUPABASE_SERVICE_ROLE_KEY
// and NEXT_PUBLIC_SUPABASE_URL from .env.local; never prints them.

import { readFileSync, writeFileSync, existsSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import os from 'node:os'

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.join(SCRIPT_DIR, '..')
const tsUrl = (rel) => path.join(REPO_ROOT, rel).replace(/\\/g, '/').replace(/^([A-Za-z]):/, 'file:///$1:')
const bs = await import(tsUrl('src/lib/outreach/brand-signals.ts'))
const { createClient } = await import('@supabase/supabase-js')

const args = process.argv.slice(2)
const arg = (name) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3)
const COMMIT = args.includes('--commit')
const RETRY = args.includes('--retry')
const RESULTS = arg('results') ?? path.join(os.tmpdir(), 'infoishai-yc-backfill.json')
const LIMIT = Number(arg('limit')) || Infinity
const PACE_MS = Math.max(Number(process.env.PACE_MS) || 2000, 1000)
const USER_AGENT = 'Mozilla/5.0 (compatible; InfoishaiCRMCheck/1.0; one-off YC directory check)'

function loadEnv() {
  const file = path.join(REPO_ROOT, '.env.local')
  if (!existsSync(file)) {throw new Error('.env.local not found')}
  const env = {}
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line)
    if (m) {env[m[1]] = m[2].replace(/^"|"$/g, '')}
  }
  return env
}

const env = loadEnv()
if (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
  console.error('NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY missing in .env.local')
  process.exit(1)
}
const supabase = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const karachiToday = () => new Date(Date.now() + 5 * 3_600_000).toISOString().slice(0, 10)

async function allYcBrands() {
  const rows = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from('outreach_brands')
      .select('lead_id, company, domain, domain_norm, website, extra')
      .eq('list', 'yc').is('deleted_at', null).order('lead_id').range(from, from + 999)
    if (error) {throw error}
    rows.push(...(data ?? []))
    if (!data || data.length < 1000) {break}
  }
  return rows
}

// Brands that already have a YC signal (none before the migration).
async function brandsWithYcSignal() {
  const have = new Set()
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from('brand_signals').select('lead_id').eq('kind', 'yc').is('removed_at', null).range(from, from + 999)
    if (error) {
      if (['PGRST205', '42P01'].includes(error.code)) {return { have, migrated: false }}
      throw error
    }
    for (const r of data ?? []) {have.add(r.lead_id)}
    if (!data || data.length < 1000) {break}
  }
  return { have, migrated: true }
}

function decodeEntities(s) {
  return s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
}

// The company record embedded in the page (Inertia data-page), only the three fields we use.
function readCompany(html) {
  const m = /data-page="([^"]*)"/.exec(html)
  if (!m) {return null}
  try {
    const c = JSON.parse(decodeEntities(m[1]))?.props?.company
    if (!c || typeof c !== 'object') {return null}
    return {
      slug: typeof c.slug === 'string' ? c.slug : null,
      website: typeof c.website === 'string' ? c.website : null,
      batch: typeof c.batch === 'string' ? c.batch : null,
    }
  } catch {
    return null
  }
}

// Tries each candidate slug (one request each, paced): the first page that
// lists the brand's website wins; otherwise the most telling reason.
async function check(brand) {
  const domain = brand.domain_norm ?? bs.normDomain(brand.domain ?? brand.website)
  const slugs = bs.ycSlugCandidates(brand.company, domain)
  const base = { lead_id: brand.lead_id, company: brand.company, domain, slug: slugs[0] ?? null }
  if (!slugs.length) {return { ...base, status: 'skipped', reason: 'no company name to build the slug from' }}
  if (!domain) {return { ...base, status: 'skipped', reason: 'brand has no domain' }}
  let best = null
  for (const [i, slug] of slugs.entries()) {
    if (i > 0) {await sleep(PACE_MS)}
    const r = await checkSlug(base, slug, domain)
    if (r.status === 'match' || r.status === 'rate_limited') {return r}
    // A page that exists says more than a 404 or a failed fetch.
    if (!best || (best.reason === 'no YC page at this slug' || best.reason.startsWith('fetch failed'))) {best = r}
  }
  return best
}

async function checkSlug(baseIn, slug, domain) {
  const base = { ...baseIn, slug }
  const url = `${bs.YC_COMPANY_URL}${encodeURIComponent(slug)}`
  let res
  try {
    res = await fetch(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'text/html' }, redirect: 'follow', signal: AbortSignal.timeout(20_000) })
  } catch (err) {
    return { ...base, url, status: 'skipped', reason: `fetch failed: ${err?.name === 'TimeoutError' ? 'timeout' : String(err?.message ?? err).slice(0, 80)}` }
  }
  if (res.status === 429) {return { ...base, url, status: 'rate_limited', reason: 'HTTP 429' }}
  if (!res.ok) {return { ...base, url, status: 'skipped', reason: res.status === 404 ? 'no YC page at this slug' : `HTTP ${res.status}` }}
  const company = readCompany(await res.text())
  if (!company?.slug) {return { ...base, url, status: 'skipped', reason: 'page loaded but has no company record' }}
  const ycUrl = `${bs.YC_COMPANY_URL}${company.slug}`
  if (!company.website) {return { ...base, url: ycUrl, status: 'skipped', reason: 'YC page lists no website' }}
  if (!bs.domainsMatch(company.website, domain)) {
    return { ...base, url: ycUrl, status: 'skipped', reason: `website differs: YC lists ${bs.normDomain(company.website)}`, yc_website: company.website }
  }
  return { ...base, url: ycUrl, status: 'match', yc_website: company.website, batch: company.batch }
}

async function fetchAll() {
  const brands = await allYcBrands()
  const { have, migrated } = await brandsWithYcSignal()
  let prior = null
  if (RETRY) {
    if (!existsSync(RESULTS)) {console.error(`--retry needs the results file ${RESULTS}`); process.exit(1)}
    prior = JSON.parse(readFileSync(RESULTS, 'utf8'))
  }
  const retryIds = prior ? new Set(prior.results.filter((r) => r.status !== 'match' && (r.reason === 'no YC page at this slug' || r.reason.startsWith('fetch failed') || r.reason.startsWith('HTTP'))).map((r) => r.lead_id)) : null
  const open = brands.filter((b) => !b.extra?.yc_url && !have.has(b.lead_id) && (!retryIds || retryIds.has(b.lead_id)))
  const todo = open.slice(0, LIMIT)
  console.log(`${brands.length} YC brands, ${brands.length - open.length} already have a YC page. Checking ${todo.length}${Number.isFinite(LIMIT) ? ` (limit ${LIMIT})` : ''}, one every ${PACE_MS / 1000} s.`)
  if (!migrated) {console.log('(brand_signals not there yet: run supabase/outreach_brand_signals_migration.sql before --commit)')}
  const results = []
  let backoff = 0
  for (const [i, b] of todo.entries()) {
    let r = await check(b)
    // A 429 waits a minute and tries once more; a second one stops the run.
    if (r.status === 'rate_limited') {
      console.log('429 from YC: waiting 60 s')
      await sleep(60_000)
      r = await check(b)
      if (r.status === 'rate_limited') {
        backoff += 1
        console.log('429 again: stopping. Re-run later; checked brands are kept in the results file.')
        results.push({ ...r, status: 'skipped', reason: 'rate limited, not checked' })
        break
      }
    }
    results.push(r)
    if ((i + 1) % 50 === 0) {console.log(`  ${i + 1} of ${todo.length}: ${results.filter((x) => x.status === 'match').length} matches`)}
    await sleep(PACE_MS)
  }
  // --retry: the new answers replace the old ones for the brands re-checked.
  // Matches keep the day they were fetched (seen_on), new or old.
  const today = karachiToday()
  for (const r of results) {r.fetched_on = today}
  const merged = prior ? [...prior.results.filter((r) => !results.some((x) => x.lead_id === r.lead_id)).map((r) => ({ fetched_on: prior.fetched_on, ...r })), ...results] : results
  const out = { fetched_on: today, fetched_at: new Date().toISOString(), total_yc: brands.length, checked: merged.length, stopped_early: backoff > 0, results: merged }
  writeFileSync(RESULTS, JSON.stringify(out, null, 2))
  return out
}

function summary(out) {
  const matches = out.results.filter((r) => r.status === 'match')
  const skipped = out.results.filter((r) => r.status !== 'match')
  const reasons = {}
  for (const r of skipped) {
    const key = r.reason.startsWith('website differs') ? 'website differs' : r.reason.startsWith('fetch failed') ? 'fetch failed' : r.reason
    reasons[key] = (reasons[key] ?? 0) + 1
  }
  console.log(`\nChecked ${out.checked} on ${out.fetched_on}: ${matches.length} match, ${skipped.length} skipped${out.stopped_early ? ' (stopped early on 429)' : ''}.`)
  for (const [k, n] of Object.entries(reasons).sort((a, b) => b[1] - a[1])) {console.log(`  ${String(n).padStart(5)}  ${k}`)}
  console.log(`\nSkipped brands (lead id, company, our domain: reason):`)
  for (const r of skipped) {console.log(`  ${r.lead_id}  ${r.company ?? ''}  ${r.domain ?? '-'}: ${r.reason}`)}
  console.log(`\nResults file: ${RESULTS}`)
  return matches
}

async function commit(out) {
  const matches = out.results.filter((r) => r.status === 'match')
  let written = 0, already = 0, failed = 0
  for (const m of matches) {
    const { data: row, error: readErr } = await supabase.from('outreach_brands').select('lead_id, extra, deleted_at, domain_norm').eq('lead_id', m.lead_id).maybeSingle()
    if (readErr) {throw readErr}
    // The brand changed since the dry run: check again rather than write.
    if (!row || row.deleted_at || !bs.domainsMatch(m.yc_website, row.domain_norm)) {console.log(`  ${m.lead_id}: changed since the check, skipped`); failed += 1; continue}
    if (!row.extra?.yc_url) {
      const { error } = await supabase.from('outreach_brands').update({ extra: { ...(row.extra ?? {}), yc_url: m.url } }).eq('lead_id', m.lead_id).is('deleted_at', null)
      if (error) {console.log(`  ${m.lead_id}: yc_url not saved (${error.code ?? error.message})`); failed += 1; continue}
    }
    const batch = typeof m.batch === 'string' && /^[WSFXP]\d{2}$/.test(m.batch) ? m.batch : null
    const { data, error } = await supabase.rpc('outreach_brand_signal_add', {
      p_lead_id: m.lead_id, p_kind: 'yc', p_source_url: m.url, p_seen_on: m.fetched_on ?? out.fetched_on, p_event_on: null,
      p_evidence: `Listed in the Y Combinator company directory, website ${bs.normDomain(m.yc_website)}`,
      p_detail: batch ? { batch } : {}, p_via: 'backfill', p_user_id: null,
    })
    if (error) {console.log(`  ${m.lead_id}: signal not saved (${error.message})`); failed += 1; continue}
    if (data?.duplicate) {already += 1} else {written += 1}
  }
  console.log(`\nCommitted: ${written} YC signals added, ${already} already there, ${failed} not written.`)
}

let out = null
if (COMMIT && !RETRY && existsSync(RESULTS) && Date.now() - statSync(RESULTS).mtimeMs < 24 * 3_600_000) {
  out = JSON.parse(readFileSync(RESULTS, 'utf8'))
  console.log(`Using the results checked at ${out.fetched_at} (${RESULTS}).`)
} else {
  out = await fetchAll()
}
summary(out)
if (COMMIT) {
  const { migrated } = await brandsWithYcSignal()
  if (!migrated) {console.log('\nNot committed: run supabase/outreach_brand_signals_migration.sql first.'); process.exit(1)}
  await commit(out)
} else {
  console.log('\nDry run: nothing written. Re-run with --commit to save the matches.')
}
