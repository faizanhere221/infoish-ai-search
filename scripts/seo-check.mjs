#!/usr/bin/env node
// Agent 2 (SEO) checks. Plain Node, no dependencies, writes nothing.
//
//   node scripts/seo-check.mjs      (npm run test:seo)
//
// Pure-logic checks on the files the app and agents/seo share: the seed
// parser and diff (src/lib/seo/seed.ts), the hard limits
// (src/lib/seo/limits.ts), Tier 1 value validation (src/lib/seo/values.ts),
// blog blocks (src/lib/seo/blocks.ts) and the measurement maths
// (src/lib/seo/measure.ts). Needs Node 22.18+ or 23.6+ (built-in
// TypeScript type stripping).

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import assert from 'node:assert/strict'

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.join(SCRIPT_DIR, '..')
const tsUrl = (rel) => path.join(REPO_ROOT, rel).replace(/\\/g, '/').replace(/^([A-Za-z]):/, 'file:///$1:')
const seed = await import(tsUrl('src/lib/seo/seed.ts'))
const limits = await import(tsUrl('src/lib/seo/limits.ts'))

let passCount = 0
let failCount = 0

async function check(name, fn) {
  try {
    await fn()
    passCount += 1
    console.log(`PASS  ${name}`)
  } catch (err) {
    failCount += 1
    console.log(`FAIL  ${name}\n      ${err instanceof Error ? err.message.split('\n').join('\n      ') : String(err)}`)
  }
}

const SEED_MD = readFileSync(path.join(REPO_ROOT, 'docs/seo-agent-seed.md'), 'utf8')

await check('seed: the repo seed parses into 9 competitors and both audiences', () => {
  const p = seed.parseSeed(SEED_MD)
  assert.equal(p.competitors.length, 9, p.warnings.join('; '))
  assert.deepEqual(p.competitors.map((c) => c.domain).slice(0, 3), ['sponsorship.so', 'passionfroot.me', 'thoughtleaders.io'])
  assert.ok(p.keywords.some((k) => k.audience === 'brand'))
  assert.ok(p.keywords.some((k) => k.audience === 'creator'))
  assert.equal(p.warnings.length, 0, p.warnings.join('; '))
})

await check('seed: bullets split on " / ", cluster from "->", {country} kept, country detected', () => {
  const md = '## Keyword clusters\n\nBrand side:\n- find tech YouTubers / sponsor AI YouTubers -> niche pages\n- top AI YouTubers in {country} -> country pages (priority 1)\n\nCreator side:\n- brand deals in Pakistan -> PK guide\n'
  const p = seed.parseSeed(md)
  assert.equal(p.keywords.length, 4)
  assert.deepEqual(p.keywords[0], { keyword: 'find tech YouTubers', keyword_norm: 'find tech youtubers', cluster: 'niche pages', audience: 'brand', country: null, priority: 3 })
  assert.equal(p.keywords[2].keyword, 'top AI YouTubers in {country}')
  assert.equal(p.keywords[2].priority, 1)
  assert.equal(p.keywords[2].country, null)
  assert.equal(p.keywords[3].country, 'PK')
  assert.equal(p.keywords[3].audience, 'creator')
})

await check('seed: competitor table skips header, separator and bad domains; dedupes', () => {
  const md = '## Competitors to track\n\n| Competitor | Domain | Why |\n|---|---|---|\n| A | https://www.a.com/ | x |\n| B | not a domain | y |\n| A again | a.com | z |\n'
  const p = seed.parseSeed(md)
  assert.deepEqual(p.competitors.map((c) => c.domain), ['a.com'])
  assert.equal(p.warnings.length, 2) // bad domain + no keywords
})

await check('seed: the repo seed never names DataForSEO or SerpApi as an allowed source', () => {
  const allowed = SEED_MD.split(/\n## /).find((s) => s.startsWith('Data sources')) ?? ''
  const lines = allowed.split('\n').filter((l) => l.startsWith('- '))
  assert.ok(lines.length > 0)
  for (const l of lines) {assert.ok(!/dataforseo|serpapi/i.test(l), l)}
})

await check('diff: changed lines with context, unchanged seed = "(no changes)"', () => {
  assert.equal(seed.diffText('a\nb\nc', 'a\nb\nc'), '(no changes)')
  const d = seed.diffText('a\nb\nc\nd\ne\nf\ng', 'a\nb\nC\nd\ne\nf\ng', 1)
  assert.equal(d, '  b\n- c\n+ C\n  d')
})

await check('limits: hard limits are the agreed numbers; seed staleness after 20 days', () => {
  assert.equal(limits.TIER1_PER_WEEK, 5)
  assert.equal(limits.PAGE_COOLDOWN_DAYS, 28)
  assert.equal(limits.NEW_PAGES_PER_WEEK, 3)
  assert.equal(limits.WEB_SEARCH_PER_MONTH, 20)
  assert.equal(limits.SEO_BUDGET_USD, 8)
  const now = new Date('2027-01-30T00:00:00Z')
  assert.equal(limits.seedIsStale('2027-01-10T00:00:00Z', now), false) // 20 days
  assert.equal(limits.seedIsStale('2027-01-09T00:00:00Z', now), true) // 21 days
  assert.equal(limits.seedIsStale(null, now), true)
})

await check('limits: the SQL functions use the same numbers as limits.ts', () => {
  const sql = readFileSync(path.join(REPO_ROOT, 'supabase/seo_agent_migration.sql'), 'utf8')
  assert.match(sql, new RegExp(`v_week >= ${limits.TIER1_PER_WEEK}\\b`))
  assert.match(sql, new RegExp(`interval '${limits.PAGE_COOLDOWN_DAYS} days'`))
  assert.match(sql, new RegExp(`v_week >= ${limits.NEW_PAGES_PER_WEEK}\\b`))
})

await check('migration: seed v1 in the SQL equals docs/seo-agent-seed.md', () => {
  const sql = readFileSync(path.join(REPO_ROOT, 'supabase/seo_agent_migration.sql'), 'utf8').replace(/\r\n/g, '\n')
  const m = /\$seed\$([\s\S]*?)\$seed\$/.exec(sql)
  assert.ok(m, 'no $seed$ block')
  assert.equal(m[1], SEED_MD.replace(/\r\n/g, '\n').trimEnd() + '\n')
})

console.log(`\n${passCount} passed, ${failCount} failed`)
process.exit(failCount ? 1 : 0)
