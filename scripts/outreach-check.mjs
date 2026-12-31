#!/usr/bin/env node
// Outreach checks. Plain Node, no dependencies.
//
//   node scripts/outreach-check.mjs
//     Pure-logic checks only (normalisation, CSV parsing, import mapping,
//     owner rule, follow-up/no-reply dates, mailbox limits, working-day
//     pace, profile links, and the Creator / Client Database rules: price
//     maths, rate age, shortlist text, "find matching creators", field and
//     row validation, rating = admins only), and follow-ups (contacted via
//     label, Gmail / webmail / profile quick-open, subject and webmail URL
//     cleaning, the other-mailbox warning). Imports src/lib/outreach/rules.ts
//     and database.ts directly; needs Node 22.18+ or 23.6+ (built-in
//     TypeScript type stripping). Writes nothing.
//
//   node scripts/outreach-check.mjs --http --confirm=outreach-check
//     Also runs HTTP checks against a running dev server (BASE_URL, default
//     http://localhost:3000): duplicate blocking (incl. across creators and
//     brands), DNC blocking, import preview/commit skipping duplicates and
//     DNC rows, mailbox daily limit, undo, edits, soft delete/restore (hidden
//     from tables and exports, still blocks duplicates, still in
//     already_in_sheet.txt), and the Database (add / restore, fields,
//     rates, campaigns, search filters, export,
//     remove, members can't set the rating or remove), brand contacts
//     (soft removal, admin restore), follow-ups (subject on Mark contacted,
//     mailbox webmail URL, mailbox filter, Today rows, follow-up defaults to
//     the first mailbox). WRITES DATA: creates leads tagged
//     source=outreach-check, a DNC entry and a mailbox with a 1/day limit,
//     then soft-deletes the leads (their rows stay, as deleted), removes the
//     DNC entry and pauses the mailbox. Needs ADMIN_TOKEN (an admin's
//     auth_token cookie, see .env.test.example) in .env.test.local;
//     OUTREACH_TOKEN adds the member 403 checks. Run the migrations first.
//     Lead assignment: with OUTREACH_TOKEN (member 1) and
//     TEST_OUTREACH_TOKEN_2 (member 2) also set, checks a member can't
//     read, edit, act on, export or reassign the other member's lead
//     (404 / 403), can't call the assign routes, and an admin can
//     (assign, owner_changed log, auto-split preview + save).
//
//     Claims ("Claim next N", same tokens): two concurrent claims never get
//     the same lead, the per-claim max and the daily cap hold, admins still
//     reassign claimed leads. Skipped when real unassigned leads exist.
//
//   Pure checks also cover assignment rules: round-robin split, Interested,
//   Stale, import owner, claim cap and allowance.
//
//   Agents (outreach_agents_migration.sql): pure checks for key format,
//   hashing and scopes; with AGENT_KEY in .env.test.local the HTTP run checks
//   the key reads what its scopes allow, every write and other section is
//   refused, approvals dedupe, decisions are idempotent (ADMIN_TOKEN or
//   SUPER_ADMIN_TOKEN) and a revoked key answers 401 (SUPER_ADMIN_TOKEN).
//
// Outreach role access (403 outside the section) lives in
// scripts/security-check.mjs (OUTREACH_TOKEN).

import { readFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import assert from 'node:assert/strict'

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.join(SCRIPT_DIR, '..')
const tsUrl = (rel) => path.join(REPO_ROOT, rel).replace(/\\/g, '/').replace(/^([A-Za-z]):/, 'file:///$1:')
const rules = await import(tsUrl('src/lib/outreach/rules.ts'))
const db = await import(tsUrl('src/lib/outreach/database.ts'))
const vet = await import(tsUrl('src/lib/outreach/vetting.ts'))
const blk = await import(tsUrl('src/lib/outreach/blocks.ts'))

let passCount = 0
let failCount = 0
let skipCount = 0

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

function skip(name, reason) {
  skipCount += 1
  console.log(`SKIP  ${name} (${reason})`)
}

// ─── Pure logic ──────────────────────────────────────────────────────────────

async function pureChecks() {
  console.log('Pure-logic checks\n')

  await check('normalizeEmail: lowercase, trim, mailto:, empty → null', () => {
    assert.equal(rules.normalizeEmail('  John.Doe@Example.COM '), 'john.doe@example.com')
    assert.equal(rules.normalizeEmail('mailto:A@B.co'), 'a@b.co')
    assert.equal(rules.normalizeEmail('   '), null)
    assert.equal(rules.normalizeEmail(null), null)
  })

  await check('normalizeUrl: no protocol/www/query/fragment/trailing slash, lowercase', () => {
    assert.equal(rules.normalizeUrl('https://www.YouTube.com/@SomeChannel/?si=abc#x'), 'youtube.com/@somechannel')
    assert.equal(rules.normalizeUrl('http://youtube.com/@somechannel///'), 'youtube.com/@somechannel')
    assert.equal(rules.normalizeUrl('youtube.com/@SomeChannel'), 'youtube.com/@somechannel')
    assert.equal(rules.normalizeUrl(' WWW.linkedin.com/in/jane '), 'linkedin.com/in/jane')
    assert.equal(rules.normalizeUrl(''), null)
  })

  await check('normalizeDomain: host only, no port', () => {
    assert.equal(rules.normalizeDomain('https://www.Acme.io/pricing?x=1'), 'acme.io')
    assert.equal(rules.normalizeDomain('acme.io:8080/path'), 'acme.io')
    assert.equal(rules.normalizeDomain('ACME.IO'), 'acme.io')
  })

  await check('the same creator in two spellings gives the same keys', () => {
    const a = rules.leadKeys('creator', { email: 'Jane@Mail.com ', profile_url: 'https://www.youtube.com/@Jane/' })
    const b = rules.leadKeys('creator', { email: 'jane@mail.com', profile_url: 'youtube.com/@jane?feature=share' })
    assert.deepEqual(a, b)
  })

  await check('brand keys fall back from domain to website', () => {
    assert.deepEqual(rules.leadKeys('brand', { website: 'https://www.acme.io/' }), [{ type: 'domain', value: 'acme.io' }])
    assert.deepEqual(rules.leadKeys('brand', { domain: 'Acme.io', website: 'other.com' }), [{ type: 'domain', value: 'acme.io' }])
  })

  await check('dncKeys adds the email domain (a DNC domain blocks every address there)', () => {
    const keys = rules.dncKeys('creator', { email: 'sam@competitor.com' })
    assert.ok(keys.some((k) => k.type === 'domain' && k.value === 'competitor.com'))
  })

  await check('parseCsv: quotes, escaped quotes, commas/newlines in quotes, CRLF, BOM, blank lines', () => {
    const text = '\uFEFFa,b,c\r\n1,"x, y","he said ""hi"""\r\n\r\n2,"line1\nline2",\n'
    assert.deepEqual(rules.parseCsv(text), [
      ['a', 'b', 'c'],
      ['1', 'x, y', 'he said "hi"'],
      ['2', 'line1\nline2', ''],
    ])
  })

  await check('toCsv: escapes quotes/commas and neutralises formula injection', () => {
    const out = rules.toCsv(['a', 'b'], [{ a: '=HYPERLINK("x")', b: 'one, two' }])
    assert.equal(out, 'a,b\r\n"\'=HYPERLINK(""x"")","one, two"')
  })

  await check('parseNumber: "5,076", "5k", "1.2M", "12%", junk', () => {
    assert.equal(rules.parseNumber('5,076'), 5076)
    assert.equal(rules.parseNumber('5k'), 5000)
    assert.equal(rules.parseNumber('1.2M'), 1200000)
    assert.equal(rules.parseNumber('12%'), 12)
    assert.equal(rules.parseNumber('n/a'), null)
    assert.equal(rules.parseBool('Yes'), true)
    assert.equal(rules.parseBool('no'), false)
    assert.equal(rules.parseBool('maybe'), null)
  })

  await check('detectFileType: by file name, review file wins over creators_', () => {
    assert.equal(rules.detectFileType('creators_new_2026-11-04.csv'), 'creators_new')
    assert.equal(rules.detectFileType('C:\\Downloads\\creators_review_new_batch3.csv'), 'creators_review_new')
    assert.equal(rules.detectFileType('sponsor_brands_new_1.csv'), 'sponsor_brands_new')
    assert.equal(rules.detectFileType('YC_BRANDS_NEW_w24.csv'), 'yc_brands_new')
    assert.equal(rules.detectFileType('creators_new_1.xlsx'), null)
    assert.equal(rules.detectFileType('random.csv'), null)
  })

  // Header rows from the real sheets (some names are cut off in the
  // screenshots, so the matchers work on prefixes too).
  const CREATOR_HEADERS = ['date_found', 'channel_name', 'channel_url', 'country', 'niche', 'found_by', 'subscribers', 'avg_views',
    'views_to_subs', 'engagement_rate', 'days_since_last_upload', 'uploads_last_30d', 'email', 'instagram', 'x_twitter', 'linkedin',
    'tiktok', 'website_or_link', 'does_sponsorships', 'sponsor_brands', 'recent_video_titles', 'status']
  const SPONSOR_HEADERS = ['domain', 'sponsor_label', 'creators_count', 'creators', 'example_video', 'example_url', 'evidence', 'first_seen']
  const YC_HEADERS = ['score', 'name', 'website', 'domain', 'one_liner', 'batch', 'batch_year', 'team_size', 'country', 'locations',
    'industry', 'tags', 'is_hiring', 'sponsors_creators', 'sponsor_creators', 'yc_url', 'status_outreach']

  await check('defaultMapping: creators_new headers', () => {
    const m = rules.defaultMapping('creator', CREATOR_HEADERS)
    assert.equal(m.channel_name, 'name')
    assert.equal(m.channel_url, 'profile_url')
    assert.equal(m.engagement_rate, '', 'scores calculated from YouTube data are never imported')
    assert.equal(m.avg_views, '')
    assert.equal(m.views_to_subs, '')
    assert.equal(m.x_twitter, 'x')
    assert.equal(m.website_or_link, 'website')
    assert.equal(m.does_sponsorships, 'does_sponsorships')
    assert.equal(m.sponsor_brands, 'sponsor_brands')
    assert.equal(m.date_found, 'extra')
    assert.equal(m.recent_video_titles, 'extra')
    assert.equal(m.status, '', 'sheet status is ignored, imports start as found')
  })

  await check('defaultMapping: truncated creator headers still map', () => {
    const m = rules.defaultMapping('creator', ['channel_n', 'channel_u', 'engagem', 'does_spo', 'sponsor_b', 'website_c'])
    assert.deepEqual(m, { channel_n: 'name', channel_u: 'profile_url', engagem: '', does_spo: 'does_sponsorships', sponsor_b: 'sponsor_brands', website_c: 'website' })
  })

  await check('defaultMapping: sponsor_brands_new headers', () => {
    const m = rules.defaultMapping('brand', SPONSOR_HEADERS)
    assert.equal(m.domain, 'domain')
    assert.equal(m.sponsor_label, 'company')
    assert.equal(m.evidence, 'why_them')
    assert.equal(m.creators_count, 'extra')
    assert.equal(m.example_video, 'extra')
  })

  await check('defaultMapping: yc_brands_new headers', () => {
    const m = rules.defaultMapping('brand', YC_HEADERS)
    assert.equal(m.name, 'company')
    assert.equal(m.website, 'website')
    assert.equal(m.one_liner, 'product')
    assert.equal(m.team_size, 'team_size')
    assert.equal(m.score, 'score')
    for (const h of ['batch', 'batch_year', 'locations', 'industry', 'tags', 'is_hiring', 'sponsors_creators', 'sponsor_creators', 'yc_url']) {
      assert.equal(m[h], 'extra', h)
    }
    assert.equal(m.country, 'country')
    assert.equal(m.domain, 'domain')
    assert.equal(m.status_outreach, '')
  })

  await check('mapRow: types values, collects notes, reports bad values', () => {
    const m = rules.defaultMapping('creator', CREATOR_HEADERS)
    const cells = CREATOR_HEADERS.map(() => '')
    const set = (h, v) => { cells[CREATOR_HEADERS.indexOf(h)] = v }
    set('channel_name', 'Jane Tech'); set('channel_url', 'youtube.com/@janetech'); set('subscribers', '125,400')
    set('avg_views', '12.5k'); set('does_sponsorships', 'Yes'); set('date_found', '2026-11-01'); set('email', 'JANE@x.com')
    const { lead, errors } = rules.mapRow('creator', CREATOR_HEADERS, cells, m, 2, { platform: 'youtube' })
    assert.deepEqual(errors, [])
    assert.equal(lead.subscribers, 125400)
    assert.equal(lead.avg_views, undefined, 'avg views from a finder file is ignored')
    assert.equal(lead.does_sponsorships, true)
    assert.equal(lead.platform, 'youtube')
    assert.equal(lead.extra.date_found, '2026-11-01')
    assert.equal(lead.notes, undefined)
    assert.equal(lead._row, 2)

    set('subscribers', 'lots'); set('email', 'not-an-email')
    const bad = rules.mapRow('creator', CREATOR_HEADERS, cells, m, 3)
    assert.equal(bad.errors.length, 2)
  })

  await check('mapRow: a brand with only a domain gets the domain as company', () => {
    const { lead, errors } = rules.mapRow('brand', ['domain'], ['acme.io'], { domain: 'domain' }, 2)
    assert.deepEqual(errors, [])
    assert.equal(lead.company, 'acme.io')
  })

  await check('mapRow: a row with no key to dedupe on is an error', () => {
    const { errors } = rules.mapRow('creator', ['channel_name'], ['No Link'], { channel_name: 'name' }, 2)
    assert.ok(errors.some((e) => e.includes('duplicates')))
  })

  await check('yc_brands row: fields, extra, country from locations, why_them built', () => {
    const m = rules.defaultMapping('brand', YC_HEADERS)
    const values = {
      score: '87', name: 'Acme AI', website: 'https://acme.ai', domain: 'acme.ai', one_liner: 'Agents for support', batch: 'W24',
      batch_year: '2024', team_size: '12', country: '', locations: 'San Francisco, CA, USA; Remote', industry: 'B2B',
      tags: 'ai; devtools', is_hiring: 'true', sponsors_creators: 'yes', sponsor_creators: 'Fireship', yc_url: 'https://www.ycombinator.com/companies/acme-ai',
      status_outreach: 'emailed',
    }
    const cells = YC_HEADERS.map((h) => values[h])
    const { lead, errors } = rules.mapRow('brand', YC_HEADERS, cells, m, 2, { fileType: 'yc_brands_new' })
    assert.deepEqual(errors, [])
    assert.equal(lead.company, 'Acme AI')
    assert.equal(lead.product, 'Agents for support')
    assert.equal(lead.score, 87)
    assert.equal(lead.team_size, '12')
    assert.equal(lead.country, 'USA')
    assert.equal(lead.why_them, 'YC W24, hiring, sponsors creators')
    assert.equal(lead.status, undefined, 'status_outreach is ignored')
    assert.deepEqual(Object.keys(lead.extra).sort(), ['batch', 'batch_year', 'industry', 'is_hiring', 'locations', 'sponsor_creators', 'sponsors_creators', 'tags', 'yc_url'])
  })

  await check('why_them: kept when the file has one, empty when nothing to say', () => {
    assert.equal(rules.buildWhyThem({ batch: 'S23' }, 'sponsor_brands_new'), 'S23')
    assert.equal(rules.buildWhyThem({ is_hiring: 'no', sponsors_creators: '0' }, 'yc_brands_new'), null)
    const { lead } = rules.mapRow('brand', ['domain', 'why_them', 'batch'], ['x.io', 'Sponsors 4 channels', 'W24'], { domain: 'domain', why_them: 'why_them', batch: 'extra' }, 2, { fileType: 'yc_brands_new' })
    assert.equal(lead.why_them, 'Sponsors 4 channels')
  })

  await check('countryFromLocations', () => {
    assert.equal(rules.countryFromLocations('Berlin, Germany'), 'Germany')
    assert.equal(rules.countryFromLocations('Remote'), 'Remote')
    assert.equal(rules.countryFromLocations('London, UK | NYC, USA'), 'UK')
    assert.equal(rules.countryFromLocations(''), null)
  })

  await check('every file type: no column disappears (each maps to a field, extra or ignore)', () => {
    for (const [type, headers] of [['creator', CREATOR_HEADERS], ['brand', SPONSOR_HEADERS], ['brand', YC_HEADERS]]) {
      const m = rules.defaultMapping(type, headers)
      assert.deepEqual(Object.keys(m).sort(), [...headers].sort())
    }
  })

  await check('spreadsheet uploads are detected (save as CSV first)', () => {
    assert.equal(rules.isSpreadsheetFile('yc_brands_new_1.xlsx'), true)
    assert.equal(rules.isSpreadsheetFile('creators.XLS'), true)
    assert.equal(rules.isSpreadsheetFile('creators_new_1.csv'), false)
  })

  await check('field validation: email', () => {
    assert.deepEqual(rules.validateLeadField('email', '  Jane@Acme.IO '), { ok: true, value: 'jane@acme.io' })
    assert.equal(rules.validateLeadField('email', 'jane@acme').ok, false)
    assert.deepEqual(rules.validateLeadField('email', ''), { ok: true, value: null })
  })

  await check('field validation: URLs get https://, other schemes are refused', () => {
    assert.deepEqual(rules.validateLeadField('website', 'acme.io/pricing'), { ok: true, value: 'https://acme.io/pricing' })
    assert.deepEqual(rules.validateLeadField('profile_url', 'http://youtube.com/@x'), { ok: true, value: 'http://youtube.com/@x' })
    assert.equal(rules.validateLeadField('website', 'javascript:alert(1)').ok, false)
    assert.equal(rules.validateLeadField('website', 'not a url').ok, false)
    assert.equal(rules.validateLeadField('linkedin', 'localhost').ok, false)
  })

  await check('field validation: social handles become profile URLs', () => {
    assert.deepEqual(rules.validateLeadField('instagram', '@jane.doe'), { ok: true, value: 'https://instagram.com/jane.doe' })
    assert.deepEqual(rules.validateLeadField('x', 'jane'), { ok: true, value: 'https://x.com/jane' })
    assert.deepEqual(rules.validateLeadField('tiktok', '@jane'), { ok: true, value: 'https://www.tiktok.com/@jane' })
    assert.deepEqual(rules.validateLeadField('instagram', 'instagram.com/jane'), { ok: true, value: 'https://instagram.com/jane' })
  })

  await check('profile links: creator main link is profile_url, then youtube/linkedin/x/instagram/tiktok/website', () => {
    const lead = {
      profile_url: 'youtube.com/@jane', linkedin: 'https://linkedin.com/in/jane', x: 'x.com/jane',
      instagram: 'https://www.instagram.com/jane/', tiktok: 'tiktok.com/@jane', website: 'jane.dev',
    }
    const links = rules.leadLinks('creator', lead)
    assert.deepEqual(links.map((l) => l.kind), ['youtube', 'linkedin', 'x', 'instagram', 'tiktok', 'website'])
    assert.equal(links[0].url, 'https://youtube.com/@jane')
    assert.deepEqual(rules.primaryLink('creator', { x: 'twitter.com/jane', website: 'jane.dev' }), { kind: 'x', url: 'https://twitter.com/jane' })
    assert.equal(rules.primaryLink('creator', { extra: { youtube: 'youtu.be/abc' } }).kind, 'youtube')
    assert.equal(rules.primaryLink('creator', {}), null)
  })

  await check('profile links: brands use website (or domain), then linkedin', () => {
    assert.deepEqual(rules.leadLinks('brand', { website: 'acme.io', linkedin: 'linkedin.com/company/acme' }).map((l) => l.url),
      ['https://acme.io', 'https://linkedin.com/company/acme'])
    assert.equal(rules.primaryLink('brand', { domain: 'acme.io' }).url, 'https://acme.io')
    assert.equal(rules.primaryLink('brand', { linkedin: 'linkedin.com/company/acme' }).kind, 'linkedin')
  })

  await check('profile links: only http(s); javascript:, data:, mailto: and junk never become links', () => {
    for (const bad of ['javascript:alert(1)', 'JavaScript:alert(1)', 'data:text/html,hi', 'mailto:a@b.co', 'vbscript:x', '@handle', 'not a url', 'localhost']) {
      assert.deepEqual(rules.leadLinks('creator', { profile_url: bad, website: bad }), [], bad)
    }
    const links = rules.leadLinks('creator', { profile_url: 'javascript:alert(1)', website: 'https://ok.dev' })
    assert.deepEqual(links, [{ kind: 'website', url: 'https://ok.dev' }])
    assert.ok(links.every((l) => /^https?:\/\//.test(l.url)))
  })

  await check('profile links: the same URL twice shows once', () => {
    const links = rules.leadLinks('creator', { profile_url: 'https://www.linkedin.com/in/jane/', linkedin: 'linkedin.com/in/jane' })
    assert.equal(links.length, 1)
    assert.equal(links[0].kind, 'linkedin')
  })

  await check('field validation: numbers >= 0, "5k" and "5,076" accepted', () => {
    assert.deepEqual(rules.validateLeadField('subscribers', '5,076'), { ok: true, value: 5076 })
    assert.deepEqual(rules.validateLeadField('avg_views', '1.25k'), { ok: true, value: 1250 })
    assert.deepEqual(rules.validateLeadField('engagement_pct', '3.5%'), { ok: true, value: 3.5 })
    assert.equal(rules.validateLeadField('score', '-1').ok, false)
    assert.equal(rules.validateLeadField('subscribers', 'lots').ok, false)
  })

  await check('field validation: domain, bool, channel, extra, length', () => {
    assert.deepEqual(rules.validateLeadField('domain', 'https://www.Acme.io/x'), { ok: true, value: 'acme.io' })
    assert.equal(rules.validateLeadField('domain', 'acme').ok, false)
    assert.deepEqual(rules.validateLeadField('does_sponsorships', 'Yes'), { ok: true, value: true })
    assert.equal(rules.validateLeadField('channel', 'fax').ok, false)
    assert.deepEqual(rules.validateLeadField('extra', { Batch: 'W24', empty: '' }), { ok: true, value: { batch: 'W24' } })
    assert.equal(rules.validateLeadField('extra', ['x']).ok, false)
    assert.equal(rules.validateLeadField('name', 'x'.repeat(256)).ok, false)
  })

  await check('validateLeadUpdates: status, lead_id and unknown fields are refused, not dropped', () => {
    const { values, errors } = rules.validateLeadUpdates('creator', { email: 'a@b.co', status: 'won', lead_id: 'C-1', company: 'x' })
    assert.deepEqual(values, { email: 'a@b.co' })
    assert.deepEqual(Object.keys(errors).sort(), ['company', 'lead_id', 'status'])
    assert.ok(rules.validateLeadUpdates('brand', { why_them: 'x' }).errors.why_them === undefined)
  })

  await check('priority creators: sponsorships or 100K+ from a raw "subscribers" CSV column', () => {
    const headers = ['channel_name', 'channel_url', 'subscribers', 'does_sponsorships']
    const mapping = rules.defaultMapping('creator', headers)
    assert.equal(mapping.subscribers, 'subscribers')
    const lead = (subs, sponsors) => rules.mapRow('creator', headers, ['X', 'https://www.youtube.com/@x', subs, sponsors], mapping, 2, {}).lead
    const d = { priority: 'P', creator: 'C', brand: 'B' }
    assert.equal(rules.ruleOwner('creator', lead('150000', 'No'), d), 'P')
    assert.equal(rules.ruleOwner('creator', lead('100,000', 'No'), d), 'P')
    assert.equal(rules.ruleOwner('creator', lead('1.2M', ''), d), 'P')
    assert.equal(rules.ruleOwner('creator', lead('5000', 'Yes'), d), 'P')
    assert.equal(rules.ruleOwner('creator', lead('99999', 'No'), d), 'C')
    assert.equal(rules.ruleOwner('creator', lead('', ''), d), 'C')
    // rule off: priority creators fall through to the creator rule, then nobody
    assert.equal(rules.ruleOwner('creator', lead('150000', 'Yes'), { ...d, priority: null }), 'C')
    assert.equal(rules.ruleOwner('creator', lead('150000', 'Yes'), { priority: null, creator: null, brand: null }), null)
    // brands never use the priority rule, and go nowhere unless the brand rule says so
    assert.equal(rules.ruleOwner('brand', { subscribers: 500_000, does_sponsorships: true }, d), 'B')
    assert.equal(rules.ruleOwner('brand', {}, { priority: 'P', creator: 'C', brand: null }), null)
  })

  await check('follow-up = contacted + 4 days, no-reply = followed up + 7 days', () => {
    assert.equal(rules.followUpDate('2026-11-04'), '2026-11-08')
    assert.equal(rules.followUpDate('2026-11-28'), '2026-12-02')
    assert.equal(rules.noReplyDate('2026-12-28'), '2027-01-04')
  })

  await check('Karachi day boundaries (UTC+5)', () => {
    assert.equal(rules.karachiToday(new Date('2026-11-04T18:59:59Z')), '2026-11-04')
    assert.equal(rules.karachiToday(new Date('2026-11-04T19:00:00Z')), '2026-11-05')
    assert.equal(rules.karachiDayStart('2026-11-05').toISOString(), '2026-11-04T19:00:00.000Z')
    assert.equal(rules.weekStart('2026-11-08'), '2026-11-02') // Sunday → Monday before
    assert.equal(rules.weekStart('2026-11-02'), '2026-11-02')
  })

  await check('mailbox warm-up: 10 / 15 / 25 / 30, custom up to 40, personal 30', () => {
    const mb = (start, extra = {}) => ({ start_date: start, is_personal: false, custom_limit: null, ...extra })
    const today = '2026-11-30'
    assert.equal(rules.mailboxDailyLimit(mb('2026-11-30'), today), 10)
    assert.equal(rules.mailboxDailyLimit(mb('2026-11-24'), today), 10) // day 6
    assert.equal(rules.mailboxDailyLimit(mb('2026-11-23'), today), 15) // day 7 = week 2
    assert.equal(rules.mailboxDailyLimit(mb('2026-11-16'), today), 25)
    assert.equal(rules.mailboxDailyLimit(mb('2026-11-09'), today), 30)
    assert.equal(rules.mailboxDailyLimit(mb('2026-11-30', { custom_limit: 35 }), today), 35)
    assert.equal(rules.mailboxDailyLimit(mb('2026-11-30', { custom_limit: 99 }), today), 40)
    assert.equal(rules.mailboxDailyLimit(mb('2026-11-30', { is_personal: true }), today), 30)
    assert.equal(rules.mailboxDailyLimit(mb('2026-11-30', { is_personal: true, custom_limit: 20 }), today), 20)
  })

  await check('mailbox state: warn at 80%, full at the limit', () => {
    assert.equal(rules.mailboxState(23, 30), 'ok')
    assert.equal(rules.mailboxState(24, 30), 'warn')
    assert.equal(rules.mailboxState(30, 30), 'full')
    assert.equal(rules.mailboxState(7, 10), 'ok')
    assert.equal(rules.mailboxState(8, 10), 'warn')
  })

  await check('working days: Mon–Fri vs Mon–Sat, Sundays never count', () => {
    // November 2026: 30 days, starts on a Sunday.
    assert.equal(rules.workingDaysBetween('2026-11-01', '2026-11-30', false), 21)
    assert.equal(rules.workingDaysBetween('2026-11-01', '2026-11-30', true), 25)
    assert.equal(rules.isWorkingDay('2026-11-07', false), false) // Saturday
    assert.equal(rules.isWorkingDay('2026-11-07', true), true)
    assert.equal(rules.isWorkingDay('2026-11-08', true), false) // Sunday
  })

  await check('month pace: on track / behind, per-day needed', () => {
    // Mon 16 Nov, Mon–Fri: 10 working days done of 21, 11 left incl. today.
    const behind = rules.monthPace(1000, 300, '2026-11-16', false)
    assert.equal(behind.workingDaysTotal, 21)
    assert.equal(behind.workingDaysLeft, 11)
    assert.equal(behind.expectedByNow, Math.round(1000 * 10 / 21))
    assert.equal(behind.onTrack, false)
    assert.equal(behind.perDayNeeded, Math.ceil(700 / 11))
    assert.equal(rules.monthPace(1000, 500, '2026-11-16', false).onTrack, true)
    assert.equal(rules.monthPace(0, 0, '2026-11-16', false).onTrack, true)
  })
}

// ─── Pure logic: Creator / Client Database ───────────────────────────────────

async function databaseChecks() {
  console.log('\nDatabase pure-logic checks\n')
  const today = '2026-11-05'
  const rates = [
    { platform: 'youtube', format: 'dedicated_video', price: 2000, currency: 'USD', quoted_at: '2026-06-01' },
    { platform: 'youtube', format: 'integration', price: 800, currency: 'USD', quoted_at: '2026-10-20' },
    { platform: 'instagram', format: 'story', price: 350, currency: 'USD', quoted_at: null },
    { platform: 'instagram', format: 'post', price: 50000, currency: 'PKR', quoted_at: null },
  ]

  await check('db platforms match PLATFORMS ids; free-text lead platforms map to them', () => {
    assert.deepEqual([...db.DB_PLATFORMS], ['youtube', 'linkedin', 'twitter', 'tiktok', 'instagram'])
    assert.equal(db.platformId(' YouTube '), 'youtube')
    assert.equal(db.platformId('X (Twitter)'), 'twitter')
    assert.equal(db.platformId('x'), 'twitter')
    assert.equal(db.platformId('IG'), 'instagram')
    assert.equal(db.platformId('github'), null)
    assert.equal(db.platformId(null), null)
  })

  await check('cheapest / typical: main currency (most rates, USD wins a tie), median, format + platform filters', () => {
    assert.deepEqual(db.cheapestAndTypical(rates), { currency: 'USD', cheapest: 350, typical: 800 })
    assert.deepEqual(db.cheapestAndTypical(rates, { formats: ['story'] }), { currency: 'USD', cheapest: 350, typical: 350 })
    assert.deepEqual(db.cheapestAndTypical(rates, { currency: 'pkr' }), { currency: 'PKR', cheapest: 50000, typical: 50000 })
    assert.deepEqual(db.cheapestAndTypical(rates, { platforms: ['youtube'] }), { currency: 'USD', cheapest: 800, typical: 1400 })
    const tie = [{ platform: 'youtube', format: 'short', price: 10, currency: 'EUR' }, { platform: 'youtube', format: 'short', price: 20, currency: 'USD' }]
    assert.equal(db.cheapestAndTypical(tie).currency, 'USD')
    assert.deepEqual(db.cheapestAndTypical([]), { currency: null, cheapest: null, typical: null })
    assert.equal(db.cheapestAndTypical(rates, { formats: ['thread'] }).cheapest, null)
  })

  await check('audience countries: percentages never replaced by vaguer data; specific data replaces vague', () => {
    assert.equal(db.mergeAudienceCountries(['US 38.8%', 'GB 21.1%'], ['United States', 'United Kingdom', 'Europe']), null)
    assert.deepEqual(db.mergeAudienceCountries(['US', 'GB'], ['United States 40%']), ['US 40%'])
    assert.deepEqual(db.mergeAudienceCountries(['US 40%'], ['Canada 5%', 'United States 30%']), ['US 40%', 'CA 5%'])
    assert.deepEqual(db.mergeAudienceCountries(['US'], ['US', 'UK']), ['US', 'GB'])
    assert.equal(db.mergeAudienceCountries(['US'], ['us']), null)
    assert.equal(db.mergeAudienceCountries(['US 44.2%', 'GB 10.3%'], ['United States 44.2%', 'United Kingdom 10.3%']), null)
    assert.deepEqual(db.mergeAudienceCountries(['US', 'GB', 'Europe (no % yet)'], ['United States', 'United Kingdom', 'Europe']), null)
    // A list saved before the codes migration comes back in codes.
    assert.deepEqual(db.mergeAudienceCountries(['United States 38.8%'], ['USA']), ['US 38.8%'])
  })

  await check('countries: stored as ISO codes, names only for display (mirrors outreach_country_code())', () => {
    for (const [v, want] of [['United States', 'US'], ['usa', 'US'], ['U.S.A.', 'US'], ['UK', 'GB'], ['england', 'GB'], ['gb', 'GB'],
      ['The Netherlands', 'NL'], ['India', 'IN'], ['IN', 'IN'], ['Brazil', 'BR'], ['Unknown (searched USA)', null], ['Unknown', null],
      ['India and UK', null], ['Europe', null], ['', null], [null, null]]) {
      assert.equal(db.countryCode(v), want, String(v))
    }
    assert.equal(db.countryEntry('United States 42%'), 'US 42%')
    assert.equal(db.countryEntry('UK (no %)'), 'GB (no %)')
    assert.equal(db.countryEntry('US ~70%'), 'US ~70%')
    assert.equal(db.countryEntry('United States: 13.4% India: 9.1%'), 'US: 13.4% India: 9.1%')
    assert.equal(db.countryEntry('Primarily USA'), 'Primarily USA', 'not one country at the start: kept')
    assert.equal(db.countryEntry('Europe ~20% (media kit'), 'Europe ~20% (media kit')
    assert.equal(db.countryOfEntry('US 37.9%'), 'US')
    assert.equal(db.countryOfEntry('India and UK'), null)
    assert.equal(db.countryName('US'), 'United States')
    assert.equal(db.countryName('GB'), 'United Kingdom')
    assert.equal(db.countryName('Unknown (searched USA)'), 'Unknown (searched USA)')
    assert.equal(db.countryEntryName('US 42%'), 'United States 42%')
    const f = db.creatorDbFilters(new URLSearchParams('country=United States,uk,US'), { isAdmin: true, callerId: 'x' })
    assert.deepEqual(f.countries, ['US', 'GB', 'US'], 'Database filters send codes')
    assert.equal(db.matchingCreatorsQuery({ target_countries: ['US', 'GB'] }), 'country=US%2CGB')
  })

  await check('agent rate formats: fixed list per platform, Reel = instagram short; quote/repost saved as other before v15', () => {
    assert.deepEqual(db.AGENT_RATE_FORMATS.ig_reel, { platform: 'instagram', format: 'short' })
    assert.deepEqual(db.AGENT_RATE_FORMATS.x_quote, { platform: 'twitter', format: 'quote' })
    assert.equal(Object.keys(db.AGENT_RATE_FORMATS).length, 12)
    for (const v of Object.values(db.AGENT_RATE_FORMATS)) {assert.ok(db.RATE_FORMATS.includes(v.format) && db.DB_PLATFORMS.includes(v.platform))}
    assert.deepEqual(db.rateForSchema({ platform: 'twitter', format: 'repost', price: 25, usage_note: 'per creator' }, false),
      { platform: 'twitter', format: 'other', price: 25, usage_note: 'Repost. per creator' })
    assert.equal(db.rateForSchema({ platform: 'twitter', format: 'quote', price: 60 }, true).format, 'quote')
    assert.equal(db.rateForSchema({ platform: 'twitter', format: 'post', price: 60 }, false).format, 'post')
  })

  await check('rate age: "quoted N days ago", stale (amber) after 90 days', () => {
    assert.equal(db.rateAgeDays('2026-06-01', today), 157)
    assert.equal(db.rateAgeLabel('2026-06-01', today), 'Quoted 157 days ago')
    assert.equal(db.rateAgeLabel('2026-11-04', today), 'Quoted 1 day ago')
    assert.equal(db.rateAgeLabel(today, today), 'Quoted today')
    assert.equal(db.rateAgeLabel(null, today), 'No quote date')
    assert.equal(db.isRateStale('2026-08-07', today), false) // 90 days
    assert.equal(db.isRateStale('2026-08-06', today), true) // 91 days
    assert.equal(db.isRateStale(null, today), false)
    assert.equal(db.rateAgeDays('junk', today), null)
  })

  await check('money and follower formatting', () => {
    assert.equal(db.formatMoney(1500, 'USD'), '$1,500')
    assert.equal(db.formatMoney('99.5', 'usd'), '$99.50')
    assert.match(db.formatMoney(50000, 'PKR'), /50,000/)
    assert.equal(db.formatMoney(null, 'USD'), '')
    assert.equal(db.formatMoney(10, 'ZZ1'), '10 ZZ1')
    assert.equal(db.formatFollowers(155000), '155K')
    assert.equal(db.formatFollowers(1250000), '1.3M')
    assert.equal(db.formatFollowers(980), '980')
  })

  await check('shortlist: name, link, followers, rate for the format; "on request" when none; nothing internal', () => {
    const text = db.shortlistText([
      { lead_id: 'C-0001', name: 'Alice', link: 'https://youtube.com/@alice', total_followers: 155000, platform_label: 'YouTube', rates, quality_rating: 5, notes: 'secret note', email: 'alice@x.com' },
      { lead_id: 'C-0002', name: '', link: null, total_followers: null, platform_label: null, rates: [] },
    ], { format: 'integration' })
    assert.equal(text, [
      '1. Alice', '   https://youtube.com/@alice', '   155K followers (YouTube)', '   Integration: $800', '',
      '2. C-0002', '   Integration: on request',
    ].join('\n'))
    assert.ok(!/secret|alice@x\.com|★/.test(text), 'no internal fields')
    assert.match(db.shortlistText([{ lead_id: 'C-1', name: 'A', link: null, total_followers: 1, platform_label: null, rates }], {}), /Rate: from \$350/)
  })

  await check('vetting: fixed verdict rules at every boundary, mirrored by the SQL generated column', () => {
    const v = vet.vettingVerdict
    // red: ads > 20 or target < 40
    assert.equal(v(20.01, 90), 'red'); assert.equal(v(0, 39.99), 'red'); assert.equal(v(25, 30), 'red')
    // amber: ads 10 to 20 or target 40 to 60 (inclusive)
    assert.equal(v(20, 90), 'amber'); assert.equal(v(10, 90), 'amber'); assert.equal(v(0, 40), 'amber'); assert.equal(v(0, 60), 'amber')
    // green otherwise
    assert.equal(v(9.99, 60.01), 'green'); assert.equal(v(0, 100), 'green')
    assert.deepEqual(vet.vettingReasons(15, 50), ['Ads traffic 15% (10 to 20%)', 'Target countries 50% (40 to 60%)'])
    assert.deepEqual(vet.vettingReasons(21, 39), ['Ads traffic 21% (over 20%)', 'Target countries 39% (under 40%)'])
    assert.deepEqual(vet.vettingReasons(5, 80), [])
  })

  await check('vetting: presenter not real is red whatever the numbers; not checked changes nothing', () => {
    const v = vet.vettingVerdict
    assert.equal(v(0, 100, false), 'red')
    assert.equal(v(15, 90, false), 'red')
    assert.equal(v(0, 100, true), 'green'); assert.equal(v(0, 100, null), 'green'); assert.equal(v(0, 100), 'green')
    assert.equal(v(15, 90, null), 'amber'); assert.equal(v(15, 90, true), 'amber')
    assert.deepEqual(vet.vettingReasons(5, 80, false), ['Presenter not real'])
    assert.deepEqual(vet.vettingReasons(5, 80, null), [])
    const row = { checked_at: '2026-12-01', created_at: '2026-12-01T10:00:00Z', expires_on: '2027-03-01', ads_share_pct: 5, target_country_share_pct: 80 }
    assert.equal(vet.vettingSummary([{ ...row, presenter_real: false }], '2026-12-28').status, 'red')
    assert.equal(vet.vettingSummary([{ ...row, presenter_real: null }], '2026-12-28').status, 'green')
    assert.ok(!vet.shortlistEligible(vet.vettingSummary([{ ...row, presenter_real: false }], '2026-12-28').status))
    // The SQL generated column (outreach_vetting_presenter_migration.sql) has the same rule.
    const sql = readFileSync(path.join(REPO_ROOT, 'supabase/outreach_vetting_presenter_migration.sql'), 'utf8')
    assert.match(sql, /WHEN presenter_real IS FALSE OR ads_share_pct > 20 OR target_country_share_pct < 40 THEN 'red'/)
    assert.match(sql, /WHEN ads_share_pct >= 10 OR target_country_share_pct <= 60 THEN 'amber'/)
  })

  await check('vetting: valid for 90 days; the latest check counts, even a red one; shortlists take green or amber only', () => {
    assert.equal(vet.vettingExpiresOn('2026-10-01'), '2026-12-30')
    assert.ok(vet.isVettingValid({ checked_at: '2026-10-01' }, '2026-12-29'))
    assert.ok(!vet.isVettingValid({ checked_at: '2026-10-01' }, '2026-12-30'), 'day 90 is expired')
    const row = (checked_at, ads, target, created_at = checked_at + 'T10:00:00Z') => ({ checked_at, created_at, expires_on: vet.vettingExpiresOn(checked_at), ads_share_pct: ads, target_country_share_pct: target })
    assert.equal(vet.vettingSummary([], '2026-12-28').status, 'none')
    assert.equal(vet.vettingSummary([row('2026-12-01', 5, 80)], '2026-12-28').status, 'green')
    assert.equal(vet.vettingSummary([row('2026-12-01', 5, 80), row('2026-12-10', '25.00', '80.00')], '2026-12-28').status, 'red')
    assert.equal(vet.vettingSummary([row('2026-09-01', 5, 80)], '2026-12-28').status, 'expired')
    const amber = vet.vettingSummary([row('2026-12-01', 12, 80)], '2026-12-28')
    assert.equal(amber.status, 'amber'); assert.deepEqual(amber.reasons, ['Ads traffic 12% (10 to 20%)'])
    assert.ok(vet.shortlistEligible('green') && vet.shortlistEligible('amber'))
    for (const s of ['red', 'expired', 'none']) {assert.ok(!vet.shortlistEligible(s), s)}
    assert.match(vet.shortlistExclusionText(vet.vettingSummary([], '2026-12-28')), /no vetting check/)
  })

  await check('creator block: reason, date and note rules; members see "Blocked" only', () => {
    const today = '2026-12-28'
    assert.deepEqual(blk.validateBlock({ reason: 'paid_engagement', blocked_on: '2026-12-28' }, today).values, { reason: 'paid_engagement', note: null, blocked_on: '2026-12-28' })
    assert.ok(blk.validateBlock({ reason: 'fake', blocked_on: today }, today).errors.reason)
    assert.ok(blk.validateBlock({ reason: 'other', blocked_on: today }, today).errors.note, 'other needs a note')
    assert.equal(blk.validateBlock({ reason: 'other', note: ' bought views ', blocked_on: today }, today).values.note, 'bought views')
    assert.ok(blk.validateBlock({ reason: 'not_real_presenter', blocked_on: '2026-12-29' }, today).errors.blocked_on, 'no future date')
    assert.ok(blk.validateBlock({ reason: 'not_real_presenter', blocked_on: '28/12/2026' }, today).errors.blocked_on)
    assert.ok(blk.validateBlock({ reason: 'other', note: 'x'.repeat(1001), blocked_on: today }, today).errors.note)
    const row = { id: 'b1', lead_id: 'C-1', profile_url_norm: 'youtube.com/@x', reason: 'paid_engagement', note: 'n', blocked_on: today, blocked_by: 'u1' }
    assert.deepEqual(blk.blockInfo(row, false), { blocked: true }, 'no reason for members or agents')
    assert.equal(blk.blockInfo(row, true).reason, 'paid_engagement')
    assert.ok(blk.isBlockedAction('contacted') && blk.isBlockedAction('followed_up'))
    assert.ok(!blk.isBlockedAction('replied') && !blk.isBlockedAction('opted_out') && !blk.isBlockedAction('bounced'), 'inbound and opt-outs are still logged')
  })

  await check('creator block: approvals name every creator they touch', () => {
    assert.deepEqual(blk.approvalCreatorIds({ type: 'shortlist', payload: { creator_lead_ids: ['C-1', 'C-2'] } }), ['C-1', 'C-2'])
    assert.deepEqual(blk.approvalCreatorIds({ type: 'reply', lead_type: 'creator', lead_id: 'C-3' }), ['C-3'])
    assert.deepEqual(blk.approvalCreatorIds({ type: 'database_update', lead_type: 'creator', lead_id: 'C-4' }), ['C-4'])
    assert.deepEqual(blk.approvalCreatorIds({ type: 'reply', lead_type: 'brand', lead_id: 'B-1' }), [], 'brand replies are never blocked')
    assert.deepEqual(blk.approvalCreatorIds({ type: 'opt_out', lead_type: 'creator', lead_id: 'C-5' }), [], 'opt-outs always go through')
    assert.ok(blk.approvalCreatorIds({ type: 'partner_link', lead_type: 'creator', lead_id: 'C-6', payload: { lead_ids: ['C-7'] } }).includes('C-7'))
  })

  await check('creator block migration: schema 24, block kept by URL after a delete, service_role only, claim and search skip blocked', () => {
    const sql = readFileSync(path.join(REPO_ROOT, 'supabase', 'outreach_creator_block_migration.sql'), 'utf8').replace(/\r\n/g, '\n')
    assert.match(sql, /SELECT 24 \$fn\$/)
    assert.match(sql, /REFERENCES outreach_creators\(lead_id\) ON DELETE SET NULL/)
    assert.match(sql, /ALTER TABLE creator_blocks ENABLE ROW LEVEL SECURITY/)
    assert.match(sql, /GRANT SELECT, INSERT, UPDATE, DELETE ON public\.creator_blocks TO service_role/)
    assert.ok(!/GRANT[^;]*TO (anon|authenticated)/.test(sql), 'never granted to anon or authenticated')
    assert.match(sql, /NOT outreach_creator_blocked\(lead_id, profile_url_norm\)/, 'claims skip blocked creators')
    assert.match(sql, /v_blocked = 'include' OR \(v_blocked = 'only'\) = c\.blocked/, 'Database search leaves them out by default')
    const exp = readFileSync(path.join(REPO_ROOT, 'src', 'app', 'api', 'admin', 'outreach', 'database', '[type]', 'export', 'route.ts'), 'utf8')
    assert.match(exp, /blocked: 'exclude'/, 'exports never carry blocked creators')
  })

  await check('vetting: validation (dates, %, countries to codes, target share from US+UK+CA+EU+AU, https attachments only)', () => {
    const ok = vet.validateVetting({ checked_at: '2026-12-01', source: 'studio_screenshot', period: '28d', ads_share_pct: '8%',
      top_countries: [{ country: 'United States', pct: 30 }, { country: 'UK', pct: 10 }, { country: 'India', pct: 25 }, { country: 'France', pct: 5 }, { country: 'Singapore', pct: 4 }],
      attachments: [{ label: 'studio.png', url: 'https://drive.google.com/x' }] }, '2026-12-28')
    assert.deepEqual(ok.errors, {})
    assert.equal(ok.values.ads_share_pct, 8)
    assert.equal(ok.values.target_country_share_pct, 45) // US 30 + GB 10 + FR 5
    assert.deepEqual(ok.values.top_countries.map((c) => c.country), ['US', 'IN', 'GB', 'FR', 'SG'])
    assert.equal(ok.values.presenter_real, null)
    const typed = vet.validateVetting({ checked_at: '2026-12-01', source: 'manual', period: '90d', ads_share_pct: 0, target_country_share_pct: 72 }, '2026-12-28')
    assert.deepEqual(typed.errors, {}); assert.equal(typed.values.target_country_share_pct, 72)
    const bad = vet.validateVetting({ checked_at: '2027-01-05', source: 'guess', period: '7d', ads_share_pct: 120, attachments: [{ label: 'x', url: 'javascript:alert(1)' }], score: 5 }, '2026-12-28')
    for (const k of ['checked_at', 'source', 'period', 'ads_share_pct', 'target_country_share_pct', 'attachments', 'score']) {assert.ok(bad.errors[k], k)}
    assert.ok(vet.validateVetting({ checked_at: '2026-12-01', source: 'manual', period: '28d', ads_share_pct: 1, top_countries: [{ country: 'US', pct: 80 }, { country: 'GB', pct: 30 }] }, '2026-12-28').errors.top_countries, 'over 100%')
  })

  await check('vetting: brands see only "Audience and traffic verified on <date>"; the shortlist text carries it and nothing else', () => {
    assert.equal(vet.verifiedLine('2026-12-04'), 'Audience and traffic verified on 4 Dec 2026')
    const text = db.shortlistText([{ lead_id: 'C-1', name: 'A', link: null, total_followers: 1, platform_label: null, rates, verified_line: vet.verifiedLine('2026-12-04') }], {})
    assert.match(text, /   Audience and traffic verified on 4 Dec 2026/)
    assert.ok(!/amber|green|red|ads|%/i.test(text), 'no verdict or numbers')
  })

  await check('"Find matching creators": niches, target countries (else the lead country), platforms, budget', () => {
    const q = new URLSearchParams(db.matchingCreatorsQuery({
      niches: ['SaaS & Software', 'Developer Tools'], target_countries: ['USA', 'UK'], country: 'Germany',
      platforms: ['youtube'], budget_min: 1000, budget_max: 5000, budget_currency: 'usd',
    }))
    assert.equal(q.get('niche'), 'SaaS & Software,Developer Tools')
    assert.equal(q.get('country'), 'USA,UK')
    assert.equal(q.get('platform'), 'youtube')
    assert.equal(q.get('max_price'), '5000')
    assert.equal(q.get('currency'), 'USD')
    const q2 = new URLSearchParams(db.matchingCreatorsQuery({ niches: [], target_countries: [], country: 'Germany', platforms: [], budget_min: null, budget_max: null }))
    assert.equal(q2.get('country'), 'Germany')
    assert.equal(q2.get('max_price'), null)
  })

  await check('Database fields: types, lists, followers map; unknown fields refused', () => {
    const r = db.validateDbFields('creator', {
      availability: 'limited', min_lead_days: '7', upfront_pct: '50%', payment_methods: ['wise', 'paypal'],
      tags: 'Fast, fast, good editing', followers: { youtube: '120k', instagram: '' }, next_available_date: '2026-12-01',
      notes: '  hi  ',
    }, { isAdmin: false })
    assert.deepEqual(r.errors, {})
    assert.deepEqual(r.values, {
      availability: 'limited', min_lead_days: 7, upfront_pct: 50, payment_methods: ['wise', 'paypal'],
      tags: ['Fast', 'good editing'], followers: { youtube: 120000 }, next_available_date: '2026-12-01', notes: 'hi',
    })
    const bad = db.validateDbFields('creator', {
      availability: 'soon', upfront_pct: 120, payment_methods: ['cash'], followers: { github: 5 }, next_available_date: '12/01',
      removed_at: 'x', min_lead_days: -1,
    }, { isAdmin: true })
    assert.deepEqual(Object.keys(bad.errors).sort(), ['availability', 'followers', 'min_lead_days', 'next_available_date', 'payment_methods', 'removed_at', 'upfront_pct'])
    assert.deepEqual(db.validateDbFields('creator', { tags: '' }, { isAdmin: false }).values.tags, [])
    // No crypto: never offered; an older entry's 'crypto' is dropped on save, not refused.
    assert.ok(!db.PAYMENT_METHODS.includes('crypto'))
    assert.equal(db.PAYMENT_METHOD_LABELS.crypto, undefined)
    const old = db.validateDbFields('creator', { payment_methods: ['wise', 'crypto'] }, { isAdmin: false })
    assert.deepEqual(old.errors, {})
    assert.deepEqual(old.values.payment_methods, ['wise'])
  })

  await check('quality rating: admins only, 1 to 5; members cannot filter or sort by it', () => {
    assert.match(db.validateDbFields('creator', { quality_rating: 4 }, { isAdmin: false }).errors.quality_rating, /admins/)
    assert.equal(db.validateDbFields('creator', { quality_rating: '4' }, { isAdmin: true }).values.quality_rating, 4)
    assert.ok(db.validateDbFields('creator', { quality_rating: 6 }, { isAdmin: true }).errors.quality_rating)
    assert.equal(db.validateDbFields('creator', { quality_rating: '' }, { isAdmin: true }).values.quality_rating, null)
    const member = db.creatorDbFilters(new URLSearchParams('min_rating=4&sort=rating'), { isAdmin: false, callerId: 'u1' })
    assert.equal(member.min_rating, null)
    assert.equal(member.sort, 'added')
    const admin = db.creatorDbFilters(new URLSearchParams('min_rating=4&sort=rating'), { isAdmin: true, callerId: 'u1' })
    assert.equal(admin.min_rating, 4)
    assert.equal(admin.sort, 'rating')
  })

  await check('client fields: stage, platforms, sizes, budget order, currency', () => {
    const r = db.validateDbFields('brand', {
      stage: 'active', platforms: ['youtube', 'tiktok'], creator_sizes: ['micro'], budget_min: '1k', budget_max: '$5,000',
      budget_currency: 'eur', niches: ['SaaS & Software'], target_countries: 'USA, UK',
    }, { isAdmin: false })
    assert.deepEqual(r.errors, {})
    assert.equal(r.values.budget_min, 1000)
    assert.equal(r.values.budget_max, 5000)
    assert.equal(r.values.budget_currency, 'EUR')
    assert.deepEqual(r.values.target_countries, ['USA', 'UK'])
    const bad = db.validateDbFields('brand', { stage: 'won', platforms: ['github'], budget_min: 9000, budget_max: 100, budget_currency: 'dollars' }, { isAdmin: true })
    assert.deepEqual(Object.keys(bad.errors).sort(), ['budget_currency', 'budget_max', 'platforms', 'stage'])
  })

  await check('rate / contact / campaign rows: required fields, defaults, partial edits, no id/lead_id', () => {
    const rate = db.validateDbItem('rates', { platform: 'youtube', format: 'integration', price: '1.5k', usage_rights: 'yes' }, false)
    assert.deepEqual(rate.errors, {})
    assert.deepEqual(rate.values, { platform: 'youtube', format: 'integration', price: 1500, usage_rights: true, currency: 'USD' })
    assert.deepEqual(Object.keys(db.validateDbItem('rates', { platform: 'github', price: -5 }, false).errors).sort(), ['format', 'platform', 'price'])
    assert.deepEqual(db.validateDbItem('rates', { price: 900 }, true).errors, {})
    assert.ok(db.validateDbItem('rates', { price: '' }, true).errors.price, 'price stays required on edit')
    assert.ok(db.validateDbItem('rates', { id: 'x', lead_id: 'C-1' }, true).errors.lead_id)
    assert.ok(db.validateDbItem('campaigns', { run_date: '2026-09-01' }, false).errors.title)
    assert.equal(db.isDbItemKind('creator', 'rates'), true)
    assert.equal(db.isDbItemKind('creator', 'campaigns'), false)
    assert.equal(db.isDbItemKind('brand', 'contacts'), false) // brand contacts live on the lead now
    assert.equal(db.isDbItemKind('brand', 'campaigns'), true)
  })

  await check('table filters: comma lists, unknown platform/format/stage values dropped, owner=me', () => {
    const f = db.creatorDbFilters(new URLSearchParams('niche=AI,SaaS&platform=youtube,github&format=short,bogus&max_price=1.5k&currency=eur&owner=me&sort=price&dir=asc'), { isAdmin: false, callerId: 'u1' })
    assert.deepEqual(f.niches, ['AI', 'SaaS'])
    assert.deepEqual(f.platforms, ['youtube'])
    assert.deepEqual(f.formats, ['short'])
    assert.equal(f.max_price, 1500)
    assert.equal(f.currency, 'EUR')
    assert.equal(f.owner, 'u1')
    assert.equal(f.sort, 'price')
    assert.equal(f.dir, 'asc')
    const b = db.brandDbFilters(new URLSearchParams('stage=active,won&min_budget=2000&sort=bogus'), { callerId: 'u1' })
    assert.deepEqual(b.stages, ['active'])
    assert.equal(b.min_budget, 2000)
    assert.equal(b.sort, 'added')
  })

  await check('"Add to Database" is offered after replied (creators) and call booked / won (brands)', () => {
    assert.deepEqual([...db.DB_OFFER_ACTIONS.creator], ['replied'])
    assert.deepEqual([...db.DB_OFFER_ACTIONS.brand], ['call_booked', 'won'])
  })
}

// ─── Pure logic: mailbox window, contacts, Apollo, lists ─────────────────────

async function contactsListsChecks() {
  console.log('\nMailbox window, contacts, Apollo and lists pure-logic checks\n')

  await check('mailbox window: 12 to 24 hours, anything else → 15 (same as outreach_mailbox_window_hours)', () => {
    assert.equal(rules.mailboxWindowHours(15), 15)
    assert.equal(rules.mailboxWindowHours('12'), 12)
    assert.equal(rules.mailboxWindowHours(24), 24)
    assert.equal(rules.mailboxWindowHours(11), 15)
    assert.equal(rules.mailboxWindowHours(25), 15)
    assert.equal(rules.mailboxWindowHours('abc'), 15)
    assert.equal(rules.mailboxWindowHours(null), 15)
  })

  await check('"next slot frees at HH:MM (Karachi)": UTC+5, other days show the date', () => {
    assert.equal(rules.karachiClock('2026-11-06T08:21:20Z'), '13:21')
    assert.equal(rules.karachiClock('2026-11-05T20:05:00Z'), '01:05')
    assert.equal(rules.karachiClock(null), null)
    const now = new Date('2026-11-06T06:00:00Z') // 11:00 Karachi
    assert.equal(rules.karachiSlotLabel('2026-11-06T08:21:20Z', now), '13:21')
    assert.equal(rules.karachiSlotLabel('2026-11-06T20:00:00Z', now), '7 Nov 01:00')
  })

  await check('outreach_mailbox_full detail "sent/limit/next_free_at" parses (Postgres timestamptz text)', () => {
    assert.deepEqual(rules.parseMailboxFullDetail('2/2/2026-11-06 13:21:20.94032+05'), { sent: 2, limit: 2, nextFreeAt: '2026-11-06T08:21:20.940Z' })
    assert.deepEqual(rules.parseMailboxFullDetail('30/30'), { sent: 30, limit: 30, nextFreeAt: null })
    assert.equal(rules.parseMailboxFullDetail('junk'), null)
    assert.equal(rules.parseMailboxFullDetail(null), null)
  })

  await check('lists from the source file name (same as outreach_list_from_source)', () => {
    assert.equal(rules.listFromSource('brand', 'yc_brands_new_2026-11-01.csv'), 'yc')
    assert.equal(rules.listFromSource('brand', 'sponsor_brands.csv'), 'sponsor')
    assert.equal(rules.listFromSource('brand', 'Apollo export.csv'), 'apollo')
    assert.equal(rules.listFromSource('brand', 'manual'), 'manual')
    assert.equal(rules.listFromSource('brand', null), 'manual')
    assert.equal(rules.listFromSource('creator', 'creators_review.csv'), 'creators_review')
    assert.equal(rules.listFromSource('creator', 'creators_review_new_x.csv'), 'creators_review')
    assert.equal(rules.listFromSource('creator', 'creators.csv'), 'creators_new')
    assert.equal(rules.listFromSource('creator', 'creators_new_x.csv'), 'creators_new')
    assert.equal(rules.listFromSource('creator', 'manual'), 'manual')
    assert.deepEqual([...rules.listsFor('brand')], ['yc', 'sponsor', 'apollo', 'cuto', 'manual'])
    assert.deepEqual([...rules.listsFor('creator')], ['creators_new', 'creators_review', 'creators_cuto', 'manual'])
  })

  await check('contacts: old contact_name splits into first / last name like the migration', () => {
    assert.deepEqual(rules.splitName('Ann Lee Smith'), { first_name: 'Ann', last_name: 'Lee Smith' })
    assert.deepEqual(rules.splitName('  Olga  '), { first_name: 'Olga', last_name: null })
    assert.deepEqual(rules.splitName(''), { first_name: null, last_name: null })
    assert.equal(rules.contactName({ first_name: 'Ann', last_name: 'Lee' }), 'Ann Lee')
    assert.equal(rules.contactName({ email: 'x@y.com' }), 'x@y.com')
  })

  await check('brand status follows the furthest-along contact; call booked / won never drop', () => {
    const s = rules.brandStatusFromContacts
    assert.equal(s(['found', 'replied', 'contacted'], 'contacted'), 'replied')
    assert.equal(s(['found', 'followed_up'], 'contacted'), 'followed_up')
    assert.equal(s(['contacted', 'bounced'], 'found'), 'contacted')
    assert.equal(s(['found', 'not_interested'], 'contacted'), 'not_interested')
    assert.equal(s(['bounced', 'no_reply'], 'followed_up'), 'bounced')
    assert.equal(s(['found', 'found'], 'found'), 'found')
    assert.equal(s(['bounced'], 'call_booked'), 'call_booked')
    assert.equal(s(['replied'], 'won'), 'won')
    assert.equal(s([], 'contacted'), 'contacted')
  })

  await check('contact fields: email / LinkedIn follow the lead rules; status is never editable here', () => {
    const ok = rules.validateContactFields({ first_name: ' Ann ', email: ' ANN@acme.io ', linkedin: 'linkedin.com/in/ann', is_primary: true }, false)
    assert.deepEqual(ok.errors, {})
    assert.deepEqual(ok.values, { first_name: 'Ann', email: 'ann@acme.io', linkedin: 'https://linkedin.com/in/ann', is_primary: true })
    assert.ok(rules.validateContactFields({ email: 'nope' }, false).errors.email)
    assert.ok(rules.validateContactFields({ linkedin: 'javascript:alert(1)' }, false).errors.linkedin)
    assert.ok(rules.validateContactFields({ status: 'replied' }, true).errors.status)
    assert.ok(rules.validateContactFields({ title: 'CMO' }, false).errors.first_name, 'needs a name, email or LinkedIn')
    assert.deepEqual(rules.validateContactFields({ title: 'CMO' }, true).errors, {}, 'an edit can change only the title')
    assert.ok(rules.validateContactFields({ is_primary: 'yes' }, true).errors.is_primary)
  })

  await check('duplicate labels: removed contact, deleted lead, live lead', () => {
    assert.equal(rules.previouslyLabel({ lead_id: 'B-0012', contact_removed: true, deleted: false }), 'Previously removed contact of B-0012')
    assert.equal(rules.previouslyLabel({ lead_id: 'C-0123', deleted: true }), 'Previously deleted: C-0123')
    assert.equal(rules.previouslyLabel({ lead_id: 'C-0123', deleted: false }), null)
  })

  await check('Apollo: detected by headers (exact spellings "Employes", "Tittle"), case-insensitive, typos tolerated', () => {
    const h = ['Company Name', 'Website', 'Employes size', 'First Name', 'Last Name', 'Tittle', 'Email', 'Linkedin']
    assert.deepEqual(rules.apolloMapping(h), {
      'Company Name': 'company', Website: 'website', 'Employes size': 'team_size', 'First Name': 'first_name',
      'Last Name': 'last_name', Tittle: 'title', Email: 'email', Linkedin: 'linkedin',
    })
    assert.equal(rules.isApolloHeaders(h), true)
    assert.equal(rules.isApolloHeaders(h.map((x) => x.toUpperCase())), true)
    const typos = rules.apolloMapping(['Comapny Name', 'webiste', 'Emploees size', 'Frist Name', 'Last Nme', 'Titel', 'Emial', 'Linkdin', 'Phone'])
    assert.deepEqual(Object.values(typos), ['company', 'website', 'team_size', 'first_name', 'last_name', 'title', 'email', 'linkedin', ''])
    // Other files are not Apollo
    assert.equal(rules.isApolloHeaders(['company', 'website', 'domain', 'country', 'batch']), false)
    assert.equal(rules.isApolloHeaders(['channel_name', 'channel_url', 'subscribers', 'email']), false)
  })

  await check('Apollo rows: website → website + domain, email / LinkedIn checked, needs a brand and a person', () => {
    const h = ['Company Name', 'Website', 'Employes size', 'First Name', 'Last Name', 'Tittle', 'Email', 'Linkedin']
    const m = rules.apolloMapping(h)
    const { row, errors } = rules.mapApolloRow(h, ['Acme', 'www.acme.io/about', '11-50', 'Ann', 'Lee', 'CMO', 'ANN@acme.io', 'linkedin.com/in/ann'], m, 2)
    assert.deepEqual(errors, [])
    assert.equal(row.website, 'https://www.acme.io/about')
    assert.equal(row.domain, 'acme.io')
    assert.equal(row.email, 'ann@acme.io')
    assert.equal(row.team_size, '11-50')
    assert.equal(row._row, 2)
    assert.ok(rules.mapApolloRow(h, ['Acme', '', '', 'Ann', '', '', 'bad-email', ''], m, 3).errors.some((e) => /email/.test(e)))
    assert.ok(rules.mapApolloRow(h, ['', '', '', 'Ann', '', '', 'a@b.co', ''], m, 4).errors.some((e) => /company/.test(e)))
    assert.ok(rules.mapApolloRow(h, ['Acme', 'acme.io', '', '', '', 'CMO', '', ''], m, 5).errors.some((e) => /contact/.test(e)))
    assert.ok(rules.mapApolloRow(h, ['Acme', 'javascript:alert(1)', '', 'Ann', '', '', '', ''], m, 6).errors.some((e) => /website/.test(e)))
    // Server re-check of an already mapped row gives the same result
    assert.deepEqual(rules.cleanApolloRow({ ...row }).row, row)
    assert.equal(rules.mapApolloRow(h, ['', 'beta.io', '', 'Bo', '', '', '', ''], m, 7).row.company, 'beta.io')
  })
}

// ─── Pure logic: follow-ups (how we reached them, where to reply) ────────────

async function followUpChecks() {
  await check('viaLabel: mailbox address for email, "<Platform> DM" for DMs, null when never reached', () => {
    assert.equal(rules.viaLabel('email', 'hello@acme.io'), 'hello@acme.io')
    assert.equal(rules.viaLabel('email', null), 'Email')
    assert.equal(rules.viaLabel('linkedin', 'ignored@acme.io'), 'LinkedIn DM')
    assert.equal(rules.viaLabel('x', null), 'X DM')
    assert.equal(rules.viaLabel('instagram', null), 'Instagram DM')
    assert.equal(rules.viaLabel('tiktok', null), 'TikTok DM')
    assert.equal(rules.viaLabel(null, null), null)
    assert.equal(rules.viaLabel(null, 'old@acme.io'), 'old@acme.io')
  })

  await check('contactedLine: "Contacted <date> by <person> via <how>", missing parts left out', () => {
    assert.equal(rules.contactedLine({ date: '2026-11-10', by: 'Faizan', via: 'hello@acme.io' }), 'Contacted 2026-11-10 by Faizan via hello@acme.io')
    assert.equal(rules.contactedLine({ date: '2026-11-10', by: null, via: 'X DM' }), 'Contacted 2026-11-10 via X DM')
    assert.equal(rules.contactedLine({ date: null }), 'Contacted')
  })

  await check('cleanSubject: one trimmed line, capped at 300, empty = null', () => {
    assert.equal(rules.cleanSubject('  Quick   question\nabout your  channel '), 'Quick question about your channel')
    assert.equal(rules.cleanSubject('   '), null)
    assert.equal(rules.cleanSubject(null), null)
    assert.equal(rules.cleanSubject(42), null)
    assert.equal(rules.cleanSubject('a'.repeat(500)).length, rules.SUBJECT_MAX_LENGTH)
  })

  await check('cleanWebmailUrl: https added, other schemes refused, empty clears', () => {
    assert.deepEqual(rules.cleanWebmailUrl('mail.hostinger.com'), { ok: true, value: 'https://mail.hostinger.com' })
    assert.deepEqual(rules.cleanWebmailUrl('https://webmail.acme.io/?_task=mail'), { ok: true, value: 'https://webmail.acme.io/?_task=mail' })
    assert.deepEqual(rules.cleanWebmailUrl(''), { ok: true, value: null })
    assert.deepEqual(rules.cleanWebmailUrl(null), { ok: true, value: null })
    assert.equal(rules.cleanWebmailUrl('javascript:alert(1)').ok, false)
    assert.equal(rules.cleanWebmailUrl('not a url').ok, false)
    assert.equal(rules.cleanWebmailUrl('localhost').ok, false)
  })

  await check('Gmail search link opens the right account and searches for the lead', () => {
    assert.equal(rules.isGmailMailbox({ address: 'me@acme.io', is_personal: true }), true)
    assert.equal(rules.isGmailMailbox({ address: 'Me@GMAIL.com', is_personal: false }), true)
    assert.equal(rules.isGmailMailbox({ address: 'out@acme.io', is_personal: false }), false)
    assert.equal(
      rules.gmailSearchUrl('faizan@acme.io', 'sam+yt@creator.co'),
      'https://mail.google.com/mail/u/?authuser=faizan%40acme.io#search/sam%2Byt%40creator.co',
    )
  })

  await check('followUpQuickOpen: webmail beats Gmail, Gmail for personal, copy otherwise, profile for DMs', () => {
    const links = rules.leadLinks('creator', { profile_url: 'https://youtube.com/@sam', linkedin: 'linkedin.com/in/sam', x: 'x.com/sam' })
    const hostinger = { address: 'out@acme.io', is_personal: false, webmail_url: 'https://mail.hostinger.com' }
    const gmail = { address: 'me@acme.io', is_personal: true, webmail_url: null }
    const plain = { address: 'out@acme.io', is_personal: false, webmail_url: null }

    assert.deepEqual(rules.followUpQuickOpen({ channel: 'email', mailbox: hostinger, email: 'sam@c.co', links }),
      { kind: 'webmail', url: 'https://mail.hostinger.com', copy: 'sam@c.co', label: 'Copy email + open webmail' })
    const g = rules.followUpQuickOpen({ channel: 'email', mailbox: gmail, email: 'sam@c.co', links })
    assert.equal(g.kind, 'gmail')
    assert.equal(g.url, rules.gmailSearchUrl('me@acme.io', 'sam@c.co'))
    assert.equal(rules.followUpQuickOpen({ channel: 'email', mailbox: { ...gmail, webmail_url: 'mail.acme.io' }, email: 'sam@c.co', links }).kind, 'webmail')
    assert.deepEqual(rules.followUpQuickOpen({ channel: 'email', mailbox: plain, email: 'sam@c.co', links }), { kind: 'copy', copy: 'sam@c.co', label: 'Copy email' })
    assert.equal(rules.followUpQuickOpen({ channel: 'email', mailbox: gmail, email: null, links }), null)
    // A bad stored webmail URL never becomes a link: falls back to Gmail / copy.
    assert.equal(rules.followUpQuickOpen({ channel: 'email', mailbox: { ...plain, webmail_url: 'javascript:alert(1)' }, email: 'sam@c.co', links }).kind, 'copy')

    assert.deepEqual(rules.followUpQuickOpen({ channel: 'linkedin', mailbox: null, email: 'sam@c.co', links }),
      { kind: 'profile', url: 'https://linkedin.com/in/sam', label: 'Open LinkedIn' })
    assert.equal(rules.followUpQuickOpen({ channel: 'x', mailbox: null, email: null, links }).url, 'https://x.com/sam')
    assert.equal(rules.followUpQuickOpen({ channel: 'tiktok', mailbox: null, email: null, links }), null, 'no TikTok link saved')
    assert.equal(rules.followUpQuickOpen({ channel: null, mailbox: null, email: 'sam@c.co', links }), null, 'never reached')
    // Old rows with a mailbox but no channel count as email.
    assert.equal(rules.followUpQuickOpen({ channel: null, mailbox: gmail, email: 'sam@c.co', links }).kind, 'gmail')
  })

  await check('follow-up from another mailbox warns about the thread; same / none says nothing', () => {
    assert.equal(rules.differentMailboxWarning('m1', 'm2', 'first@acme.io'),
      'First email went from first@acme.io; reply from the same mailbox to keep the thread.')
    assert.equal(rules.differentMailboxWarning('m1', 'm1', 'first@acme.io'), null)
    assert.equal(rules.differentMailboxWarning(null, 'm2', null), null, 'first contact was a DM or unknown')
    assert.equal(rules.differentMailboxWarning('m1', '', 'first@acme.io'), null, 'nothing picked yet')
  })
}

// ─── HTTP (writes data) ──────────────────────────────────────────────────────

function loadEnvFile(filePath) {
  const env = {}
  if (!existsSync(filePath)) {return env}
  for (const rawLine of readFileSync(filePath, 'utf-8').split('\n')) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) {continue}
    const eq = line.indexOf('=')
    if (eq === -1) {continue}
    let value = line.slice(eq + 1).trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {value = value.slice(1, -1)}
    env[line.slice(0, eq).trim()] = value
  }
  return env
}

async function httpChecks() {
  const fileEnv = loadEnvFile(path.join(REPO_ROOT, '.env.test.local'))
  const getEnv = (k) => process.env[k] ?? fileEnv[k] ?? ''
  const BASE_URL = getEnv('BASE_URL') || 'http://localhost:3000'
  const ADMIN_TOKEN = getEnv('ADMIN_TOKEN')
  const OUTREACH_TOKEN = getEnv('OUTREACH_TOKEN') // optional: member 403 checks
  console.log(`\nHTTP checks against ${BASE_URL} (writes data)\n`)
  if (!ADMIN_TOKEN) {
    skip('HTTP outreach checks', 'ADMIN_TOKEN not set in .env.test.local')
    return
  }

  const headers = { Cookie: `auth_token=${ADMIN_TOKEN}`, 'Content-Type': 'application/json' }
  const call = async (method, urlPath, body) => {
    const res = await fetch(`${BASE_URL}${urlPath}`, { method, headers, body: body ? JSON.stringify(body) : undefined })
    let json = null
    try { json = await res.json() } catch { /* non-JSON */ }
    return { status: res.status, json }
  }
  const raw = async (method, urlPath) => {
    const res = await fetch(`${BASE_URL}${urlPath}`, { method, headers })
    return { status: res.status, text: await res.text() }
  }

  const tag = `oc${Date.now()}`
  const email1 = `${tag}.one@outreach-check.invalid`
  const email2 = `${tag}.dnc@outreach-check.invalid`
  const email3 = `${tag}.three@outreach-check.invalid`
  const created = []
  let dncId = null
  let mailboxId = null
  let fuMailboxId = null // follow-up checks

  try {
    const team = await call('GET', '/api/admin/outreach/team').catch(() => null)
    if (!team) {
      skip('HTTP outreach checks', `no server at ${BASE_URL}; start the dev server first`)
      return
    }
    if (team.status !== 200) {
      skip('HTTP outreach checks', `GET /api/admin/outreach/team returned ${team.status}; is the migration applied and ADMIN_TOKEN fresh?`)
      return
    }

    await check('add creator A', async () => {
      const r = await call('POST', '/api/admin/outreach/leads/creators', {
        name: `${tag} A`, email: email1, profile_url: `https://www.youtube.com/@${tag}A`, source: 'outreach-check',
      })
      assert.equal(r.status, 201, JSON.stringify(r.json))
      assert.match(r.json.lead.lead_id, /^C-\d{4,}$/)
      created.push(['creators', r.json.lead.lead_id])
    })
    const leadA = created[0]?.[1]

    await check('duplicate email (other case + spaces) is blocked with the existing lead id', async () => {
      const r = await call('POST', '/api/admin/outreach/leads/creators', { name: 'dupe', email: `  ${email1.toUpperCase()} `, source: 'outreach-check' })
      assert.equal(r.status, 409)
      assert.equal(r.json.duplicates?.[0]?.lead_id, leadA)
    })

    await check('duplicate profile URL (other spelling) is blocked', async () => {
      const r = await call('POST', '/api/admin/outreach/leads/creators', { name: 'dupe', profile_url: `youtube.com/@${tag.toUpperCase()}a/?si=1`, source: 'outreach-check' })
      assert.equal(r.status, 409)
      assert.equal(r.json.duplicates?.[0]?.lead_id, leadA)
    })

    await check('email is unique across creators AND brands', async () => {
      const r = await call('POST', '/api/admin/outreach/leads/brands', { company: 'dupe co', email: email1, domain: `${tag}.invalid`, source: 'outreach-check' })
      assert.equal(r.status, 409)
      assert.equal(r.json.duplicates?.[0]?.lead_id, leadA)
    })

    await check('add a DNC email', async () => {
      const r = await call('POST', '/api/admin/outreach/dnc', { key_type: 'email', value: email2.toUpperCase(), reason: 'removal_request' })
      assert.equal(r.status, 201, JSON.stringify(r.json))
      assert.equal(r.json.entry.key_value, email2)
      dncId = r.json.entry.id
    })

    await check('a lead on the DNC list is blocked', async () => {
      const r = await call('POST', '/api/admin/outreach/leads/creators', { name: 'dnc', email: email2, source: 'outreach-check' })
      assert.equal(r.status, 409, JSON.stringify(r.json))
      assert.match(r.json.error, /do-not-contact/)
    })

    const importRows = [
      { _row: 2, name: 'dup of A', email: email1 },
      { _row: 3, name: 'dnc row', email: email2 },
      { _row: 4, name: 'new row', email: email3, profile_url: `youtube.com/@${tag}three`, subscribers: 150000 },
      { _row: 5, name: 'no key' },
      { _row: 6, name: 'same as row 4', profile_url: `https://youtube.com/@${tag}THREE/` },
    ]

    await check('import preview: 1 new, 2 duplicates, 1 DNC, 1 error', async () => {
      const r = await call('POST', '/api/admin/outreach/import/preview', { lead_type: 'creator', rows: importRows })
      assert.equal(r.status, 200, JSON.stringify(r.json))
      assert.deepEqual(r.json.counts, { new: 1, duplicate: 2, dnc: 1, error: 1 })
      const byRow = Object.fromEntries(r.json.rows.map((x) => [x._row ?? x.row, x]))
      assert.equal(byRow[2].match.lead_id, leadA)
      assert.equal(byRow[6].duplicateOfRow, 4)
    })

    await check('import commit: inserts the new row, skips and reports the rest', async () => {
      const r = await call('POST', '/api/admin/outreach/import/commit', { lead_type: 'creator', source: 'outreach-check', rows: importRows })
      assert.equal(r.status, 200, JSON.stringify(r.json))
      assert.equal(r.json.inserted, 1)
      assert.equal(r.json.skipped.length, 4)
      const found = await call('GET', `/api/admin/outreach/leads/creators?q=${encodeURIComponent(`${tag}three`)}`)
      const lead = found.json.leads.find((l) => l.email === email3)
      assert.ok(lead, 'imported lead not found')
      created.push(['creators', lead.lead_id])
    })

    const patchA = (body) => call('PATCH', `/api/admin/outreach/leads/creators/${leadA}`, body)

    await check('edit: email already used by another lead → 409 naming that lead, on the email field', async () => {
      const r = await patchA({ email: email3.toUpperCase() })
      assert.equal(r.status, 409, JSON.stringify(r.json))
      assert.match(r.json.fields.email[0], /^Already used by C-\d+/)
    })

    await check('edit: email on the DNC list → 409 on the email field', async () => {
      const r = await patchA({ email: email2 })
      assert.equal(r.status, 409, JSON.stringify(r.json))
      assert.match(r.json.fields.email[0], /do-not-contact/)
    })

    await check('edit: invalid values → 400 per field, never 500', async () => {
      const r = await patchA({ email: 'not-an-email', subscribers: '-5', website: 'javascript:alert(1)' })
      assert.equal(r.status, 400, JSON.stringify(r.json))
      assert.deepEqual(Object.keys(r.json.fields).sort(), ['email', 'subscribers', 'website'])
    })

    await check('edit: status and lead_id are not editable', async () => {
      const r = await patchA({ status: 'signed_up', lead_id: 'C-9' })
      assert.equal(r.status, 400, JSON.stringify(r.json))
      assert.ok(r.json.fields.status && r.json.fields.lead_id)
    })

    await check('edit: normalises values and logs old → new as "edited"', async () => {
      const r = await patchA({ website: `${tag}.example`, subscribers: '5k', extra: { batch: 'W24' } })
      assert.equal(r.status, 200, JSON.stringify(r.json))
      assert.equal(r.json.lead.website, `https://${tag}.example`)
      assert.equal(r.json.lead.subscribers, 5000)
      assert.equal(r.json.lead.extra.batch, 'W24')
      const again = await patchA({ website: `https://${tag}.example`, subscribers: 5000 })
      assert.equal(again.json.changed, false, 'saving the same values logs nothing')
      const detail = (await call('GET', `/api/admin/outreach/leads/creators/${leadA}`)).json
      const edits = detail.activity.filter((a) => a.action === 'edited')
      assert.equal(edits.length, 1)
      assert.deepEqual(edits[0].changes.subscribers, { old: null, new: 5000 })
    })

    await check('search finds extra fields', async () => {
      const r = await call('GET', `/api/admin/outreach/leads/creators?q=W24&limit=200`)
      assert.ok(r.json.leads.some((l) => l.lead_id === leadA))
    })

    await check('missing-email filter and counter', async () => {
      const all = await call('GET', `/api/admin/outreach/leads/creators?q=${tag}&limit=200`)
      const missing = await call('GET', `/api/admin/outreach/leads/creators?q=${tag}&missing=email&limit=200`)
      assert.equal(missing.status, 200)
      assert.ok(missing.json.leads.every((l) => !l.email))
      assert.equal(all.json.missingEmailCount, missing.json.total)
    })

    await check('add a mailbox with a 1/day limit', async () => {
      const r = await call('POST', '/api/admin/outreach/mailboxes', {
        address: `${tag}@outreach-check.invalid`, start_date: '2026-01-01', is_personal: false, custom_limit: 1,
      })
      assert.equal(r.status, 201, JSON.stringify(r.json))
      mailboxId = r.json.mailbox.id
    })

    let firstActivity = null
    await check('contacted: status, follow-up date, mailbox count', async () => {
      const r = await call('POST', '/api/admin/outreach/actions', { lead_id: leadA, action: 'contacted', channel: 'email', mailbox_id: mailboxId })
      assert.equal(r.status, 200, JSON.stringify(r.json))
      assert.equal(r.json.result.mailbox_sent_today, 1)
      assert.equal(r.json.result.mailbox_limit, 1)
      firstActivity = r.json.result.activity_id
      const lead = (await call('GET', `/api/admin/outreach/leads/creators/${leadA}`)).json.lead
      assert.equal(lead.status, 'contacted')
      assert.equal(lead.follow_up_date, rules.followUpDate(lead.date_contacted))
    })

    await check('mailbox at its limit blocks the next send', async () => {
      const second = created[1]?.[1]
      const r = await call('POST', '/api/admin/outreach/actions', { lead_id: second, action: 'contacted', channel: 'email', mailbox_id: mailboxId })
      assert.equal(r.status, 409, JSON.stringify(r.json))
      assert.equal(r.json.code, 'outreach_mailbox_full')
    })

    await check('DMs need no mailbox', async () => {
      const second = created[1]?.[1]
      const r = await call('POST', '/api/admin/outreach/actions', { lead_id: second, action: 'contacted', channel: 'linkedin' })
      assert.equal(r.status, 200, JSON.stringify(r.json))
      assert.equal(r.json.result.mailbox_id, null)
    })

    await check('undo restores the lead and frees the mailbox send', async () => {
      const r = await call('POST', '/api/admin/outreach/actions/undo', { activity_id: firstActivity })
      assert.equal(r.status, 200, JSON.stringify(r.json))
      const lead = (await call('GET', `/api/admin/outreach/leads/creators/${leadA}`)).json.lead
      assert.equal(lead.status, 'found')
      assert.equal(lead.follow_up_date, null)
      const again = await call('POST', '/api/admin/outreach/actions/undo', { activity_id: firstActivity })
      assert.equal(again.status, 409)
    })

    await check('opted out adds the email to the DNC list and flags the lead', async () => {
      const r = await call('POST', '/api/admin/outreach/actions', { lead_id: leadA, action: 'opted_out' })
      assert.equal(r.status, 200, JSON.stringify(r.json))
      const lead = (await call('GET', `/api/admin/outreach/leads/creators/${leadA}`)).json.lead
      assert.equal(lead.dnc, true)
      const undo = await call('POST', '/api/admin/outreach/actions/undo', { activity_id: r.json.result.activity_id })
      assert.equal(undo.status, 200)
      const after = (await call('GET', `/api/admin/outreach/leads/creators/${leadA}`)).json.lead
      assert.equal(after.dnc, false, 'undo should remove the DNC entry the opt-out added')
    })

    // ── Soft delete / restore ──
    const email4 = `${tag}.deleted@outreach-check.invalid`
    let leadD = null
    await check('add creator D (to delete)', async () => {
      const r = await call('POST', '/api/admin/outreach/leads/creators', {
        name: `${tag} D`, email: email4, profile_url: `youtube.com/@${tag}D`, x: `x.com/${tag}d`, source: 'outreach-check',
      })
      assert.equal(r.status, 201, JSON.stringify(r.json))
      leadD = r.json.lead.lead_id
      created.push(['creators', leadD])
    })
    const inTable = async (q, extra = '') =>
      (await call('GET', `/api/admin/outreach/leads/creators?q=${encodeURIComponent(q)}&limit=200${extra}`)).json

    await check('"select all matching": ids=1 returns every matching lead id', async () => {
      const r = await call('GET', `/api/admin/outreach/leads/creators?q=${tag}&ids=1`)
      assert.equal(r.status, 200, JSON.stringify(r.json))
      assert.ok(r.json.ids.includes(leadA) && r.json.ids.includes(leadD))
      assert.equal(r.json.total, (await inTable(tag)).total)
    })

    await check('delete: hidden from the table, counts and export; listed under the Deleted filter', async () => {
      const r = await call('POST', '/api/admin/outreach/leads/creators/delete', { lead_ids: [leadD] })
      assert.equal(r.status, 200, JSON.stringify(r.json))
      assert.equal(r.json.deleted, 1)
      const visible = await inTable(leadD)
      assert.equal(visible.total, 0)
      assert.ok(!(await inTable(tag)).leads.some((l) => l.lead_id === leadD))
      const deleted = await inTable(leadD, '&deleted=1')
      assert.equal(deleted.total, 1)
      assert.ok(deleted.leads[0].deleted_at && deleted.leads[0].deleted_by)
      const csv = await raw('GET', `/api/admin/outreach/leads/creators/export?q=${tag}`)
      assert.equal(csv.status, 200)
      assert.ok(!csv.text.includes(email4), 'deleted lead must not be exported')
      assert.ok(csv.text.includes(leadA), 'other leads are still exported')
    })

    await check('delete again changes nothing (reported as skipped)', async () => {
      const r = await call('POST', '/api/admin/outreach/leads/creators/delete', { lead_ids: [leadD] })
      assert.equal(r.status, 200)
      assert.equal(r.json.deleted, 0)
      assert.equal(r.json.skipped, 1)
    })

    await check('a deleted lead still blocks duplicates: "Previously deleted: C-…" on add, check and import', async () => {
      const add = await call('POST', '/api/admin/outreach/leads/creators', { name: 'again', email: email4.toUpperCase(), source: 'outreach-check' })
      assert.equal(add.status, 409, JSON.stringify(add.json))
      assert.equal(add.json.error, `Previously deleted: ${leadD}`)
      const dup = await call('GET', `/api/admin/outreach/check-duplicate?type=creator&email=${encodeURIComponent(email4)}`)
      assert.equal(dup.json.duplicates[0].lead_id, leadD)
      assert.equal(dup.json.duplicates[0].deleted, true)
      const preview = await call('POST', '/api/admin/outreach/import/preview', {
        lead_type: 'creator', rows: [{ _row: 2, name: 'again', profile_url: `https://www.youtube.com/@${tag}d/` }],
      })
      assert.equal(preview.status, 200, JSON.stringify(preview.json))
      assert.equal(preview.json.rows[0].status, 'duplicate')
      assert.equal(preview.json.rows[0].reasons[0], `Previously deleted: ${leadD}`)
      const edit = await call('PATCH', `/api/admin/outreach/leads/creators/${created[1][1]}`, { email: email4 })
      assert.equal(edit.status, 409, JSON.stringify(edit.json))
      assert.equal(edit.json.fields.email[0], `Previously deleted: ${leadD}`)
    })

    await check('a deleted lead stays in already_in_sheet.txt', async () => {
      const r = await raw('GET', '/api/admin/outreach/export/already-in-sheet')
      assert.equal(r.status, 200)
      assert.ok(r.text.split('\n').includes(email4))
    })

    await check('a deleted lead takes no actions or edits until restored (409, never 500)', async () => {
      const act = await call('POST', '/api/admin/outreach/actions', { lead_id: leadD, action: 'contacted', channel: 'linkedin' })
      assert.equal(act.status, 409, JSON.stringify(act.json))
      assert.equal(act.json.code, 'outreach_deleted')
      const edit = await call('PATCH', `/api/admin/outreach/leads/creators/${leadD}`, { notes: 'x' })
      assert.equal(edit.status, 409, JSON.stringify(edit.json))
    })

    await check('restore: back in the table; delete and restore both logged', async () => {
      const r = await call('POST', '/api/admin/outreach/leads/creators/restore', { lead_ids: [leadD] })
      assert.equal(r.status, 200, JSON.stringify(r.json))
      assert.equal(r.json.restored, 1)
      assert.equal((await inTable(leadD)).total, 1)
      const detail = (await call('GET', `/api/admin/outreach/leads/creators/${leadD}`)).json
      assert.equal(detail.lead.deleted_at, null)
      const actions = detail.activity.map((a) => a.action)
      assert.ok(actions.includes('deleted') && actions.includes('restored'), actions.join(','))
    })

    await check('per-row DELETE is a soft delete too', async () => {
      const r = await call('DELETE', `/api/admin/outreach/leads/creators/${leadD}`)
      assert.equal(r.status, 200, JSON.stringify(r.json))
      const detail = (await call('GET', `/api/admin/outreach/leads/creators/${leadD}`)).json
      assert.ok(detail.lead.deleted_at, 'row should still exist with deleted_at set')
    })

    // ── Creator / Client Database ──
    const dbApi = '/api/admin/outreach/database'
    let dbC = null // creator lead promoted to the Database
    let dbDirect = null // creator added directly
    let dbB = null // brand lead promoted to the Database

    await check('database: add a creator lead (201), again = already (200); the leads table shows it as in_db', async () => {
      const lead = await call('POST', '/api/admin/outreach/leads/creators', {
        name: `${tag} DB`, email: `${tag}.db@outreach-check.invalid`, profile_url: `https://www.youtube.com/@${tag}db`,
        platform: 'YouTube', subscribers: 150000, niche: 'AI tools', country: 'UK', source: 'outreach-check',
      })
      assert.equal(lead.status, 201, JSON.stringify(lead.json))
      dbC = lead.json.lead.lead_id
      created.push(['creators', dbC])
      const a = await call('POST', `${dbApi}/creators`, { lead_id: dbC })
      assert.equal(a.status, 201, JSON.stringify(a.json))
      assert.equal(a.json.added, true)
      const b = await call('POST', `${dbApi}/creators`, { lead_id: dbC })
      assert.equal(b.status, 200, JSON.stringify(b.json))
      assert.equal(b.json.already, true)
      const list = await call('GET', `/api/admin/outreach/leads/creators?q=${dbC}`)
      assert.equal(list.json.leads[0]?.in_db, true)
      assert.equal((await call('POST', `${dbApi}/creators`, { lead_id: 'C-99999999' })).status, 404)
    })

    await check('database: fields save and only changes are logged; bad values → 400 per field', async () => {
      const r = await call('PATCH', `${dbApi}/creators/${dbC}`, { availability: 'limited', tags: [tag, 'fast'], followers: { instagram: '5k' }, upfront_pct: 50 })
      assert.equal(r.status, 200, JSON.stringify(r.json))
      assert.deepEqual(Object.keys(r.json.changes).sort(), ['availability', 'followers', 'tags', 'upfront_pct'])
      const same = await call('PATCH', `${dbApi}/creators/${dbC}`, { availability: 'limited' })
      assert.equal(same.status, 200)
      assert.deepEqual(same.json.changes, {})
      const bad = await call('PATCH', `${dbApi}/creators/${dbC}`, { availability: 'soon', removed_at: '2020-01-01' })
      assert.equal(bad.status, 400, JSON.stringify(bad.json))
      assert.ok(bad.json.fields.availability && bad.json.fields.removed_at)
    })

    await check('database: rates add / edit / delete; a bad rate → 400 on its field', async () => {
      const base = `${dbApi}/creators/${dbC}/rates`
      const r1 = await call('POST', base, { platform: 'youtube', format: 'dedicated_video', price: 2000, currency: 'USD', quoted_at: '2026-06-01' })
      assert.equal(r1.status, 201, JSON.stringify(r1.json))
      assert.equal((await call('POST', base, { platform: 'youtube', format: 'integration', price: '800' })).status, 201)
      const r3 = await call('POST', base, { platform: 'instagram', format: 'story', price: 350, usage_rights: true, usage_note: '30 days' })
      assert.equal(r3.status, 201)
      const bad = await call('POST', base, { platform: 'github', format: 'story', price: -1 })
      assert.equal(bad.status, 400)
      assert.ok(bad.json.fields.platform && bad.json.fields.price)
      const edit = await call('PATCH', `${base}/${r3.json.item.id}`, { price: 300 })
      assert.equal(edit.status, 200, JSON.stringify(edit.json))
      assert.equal(Number(edit.json.item.price), 300)
      const tmp = await call('POST', base, { platform: 'tiktok', format: 'short', price: 100 })
      assert.equal((await call('DELETE', `${base}/${tmp.json.item.id}`)).status, 200)
      assert.equal((await call('DELETE', `${base}/${tmp.json.item.id}`)).status, 404)
      // A rate id from another entry never matches this one
      assert.equal((await call('PATCH', `${dbApi}/creators/C-99999999/rates/${r1.json.item.id}`, { price: 1 })).status, 404)
    })

    await check('database search: cheapest / typical, budget, format, platform, country, niche (contains), tag, sort', async () => {
      const q = (extra) => call('GET', `${dbApi}/creators?tag=${encodeURIComponent(tag)}${extra}`)
      const all = await q('')
      assert.equal(all.status, 200, JSON.stringify(all.json))
      assert.equal(all.json.total, 1)
      const row = all.json.rows[0]
      assert.equal(row.lead_id, dbC)
      assert.equal(Number(row.cheapest), 300)
      assert.equal(Number(row.typical), 800)
      assert.equal(row.rate_currency, 'USD')
      assert.equal(Number(row.total_followers), 155000)
      assert.deepEqual(row.all_platforms, ['instagram', 'youtube'])
      assert.equal(row.last_quoted_at !== null, true)
      assert.ok(!('email_norm' in row), 'internal key column not sent')
      assert.equal((await q('&max_price=500')).json.total, 1)
      assert.equal((await q('&max_price=500&format=dedicated_video')).json.total, 0)
      assert.equal((await q('&max_price=500&currency=EUR')).json.total, 0)
      assert.equal((await q('&platform=tiktok')).json.total, 0)
      assert.equal((await q('&country=uk')).json.total, 1)
      assert.equal((await q(`&niche=${encodeURIComponent('AI Tools & Automation')}`)).json.total, 1)
      assert.equal((await q('&niche=Fintech')).json.total, 0)
      assert.equal((await q('&availability=booked')).json.total, 0)
      assert.equal((await q('&sort=price&dir=asc')).status, 200)
    })

    await check('database: detail has the lead, rates and activity; CSV export has the row', async () => {
      const d = await call('GET', `${dbApi}/creators/${dbC}`)
      assert.equal(d.status, 200, JSON.stringify(d.json))
      assert.equal(d.json.lead.lead_id, dbC)
      assert.equal(d.json.rates.length, 3)
      const actions = d.json.activity.map((a) => a.action)
      assert.ok(actions.includes('db_added') && actions.includes('db_edited'), actions.join(','))
      const csv = await raw('GET', `${dbApi}/creators/export?tag=${encodeURIComponent(tag)}`)
      assert.equal(csv.status, 200)
      assert.ok(csv.text.includes(dbC) && csv.text.includes('Integration: 800'), csv.text.slice(0, 400))
    })

    await check('database: add directly creates the lead as replied; a duplicate is 409 naming the existing lead', async () => {
      const email = `${tag}.direct@outreach-check.invalid`
      const r = await call('POST', `${dbApi}/creators`, { lead: { name: `${tag} Direct`, email, profile_url: `https://www.youtube.com/@${tag}direct`, source: 'outreach-check' } })
      assert.equal(r.status, 201, JSON.stringify(r.json))
      assert.equal(r.json.created, true)
      dbDirect = r.json.lead_id
      created.push(['creators', dbDirect])
      const lead = await call('GET', `/api/admin/outreach/leads/creators/${dbDirect}`)
      assert.equal(lead.json.lead.status, 'replied')
      const dup = await call('POST', `${dbApi}/creators`, { lead: { name: 'again', email: email.toUpperCase() } })
      assert.equal(dup.status, 409, JSON.stringify(dup.json))
      assert.equal(dup.json.duplicates[0].lead_id, dbDirect)
      const badStatus = await call('POST', `${dbApi}/creators`, { lead: { email: `${tag}.x@outreach-check.invalid` }, status: 'won' })
      assert.equal(badStatus.status, 400)
    })

    await check('a replied action offers "Add to Database" only when the lead is not in it yet', async () => {
      const e = await call('POST', '/api/admin/outreach/leads/creators', { name: `${tag} E`, email: `${tag}.e@outreach-check.invalid`, source: 'outreach-check' })
      assert.equal(e.status, 201)
      created.push(['creators', e.json.lead.lead_id])
      const offer = await call('POST', '/api/admin/outreach/actions', { lead_id: e.json.lead.lead_id, action: 'replied' })
      assert.equal(offer.status, 200, JSON.stringify(offer.json))
      assert.equal(offer.json.dbOffer, true)
      const noOffer = await call('POST', '/api/admin/outreach/actions', { lead_id: dbC, action: 'replied' })
      assert.equal(noOffer.status, 200, JSON.stringify(noOffer.json))
      assert.equal(noOffer.json.dbOffer, false)
    })

    await check('client database: fields, budget order, campaigns, search', async () => {
      const domain = `${tag}-brand.invalid`
      const lead = await call('POST', '/api/admin/outreach/leads/brands', { company: `${tag} Brand`, domain, contact_name: 'Ann', email: `ann@${domain}`, country: 'Germany', source: 'outreach-check' })
      assert.equal(lead.status, 201, JSON.stringify(lead.json))
      dbB = lead.json.lead.lead_id
      created.push(['brands', dbB])
      assert.equal((await call('POST', `${dbApi}/brands`, { lead_id: dbB })).status, 201)
      const f = await call('PATCH', `${dbApi}/brands/${dbB}`, { stage: 'active', niches: ['SaaS & Software'], target_countries: ['USA'], budget_min: 1000, budget_max: 5000, platforms: ['youtube'] })
      assert.equal(f.status, 200, JSON.stringify(f.json))
      const order = await call('PATCH', `${dbApi}/brands/${dbB}`, { budget_min: 9000 })
      assert.equal(order.status, 400, JSON.stringify(order.json))
      // Contacts belong to the lead now (/leads/brands/[id]/contacts), not the Database.
      assert.equal((await call('POST', `${dbApi}/brands/${dbB}/contacts`, { first_name: 'x' })).status, 404)
      const camp = await call('POST', `${dbApi}/brands/${dbB}/campaigns`, { title: 'Launch', run_date: '2026-09-01', total_budget: '4k' })
      assert.equal(camp.status, 201, JSON.stringify(camp.json))
      assert.equal((await call('POST', `${dbApi}/brands/${dbB}/rates`, { price: 1 })).status, 404)
      const s = (extra) => call('GET', `${dbApi}/brands?q=${encodeURIComponent(tag)}${extra}`)
      const found = await s('&stage=active&min_budget=4000&country=usa&niche=' + encodeURIComponent('SaaS & Software'))
      assert.equal(found.json.total, 1, JSON.stringify(found.json))
      assert.equal(found.json.rows[0].campaigns_count, 1)
      assert.equal((await s('&min_budget=6000')).json.total, 0)
      assert.equal((await s('&stage=past')).json.total, 0)
      const csv = await raw('GET', `${dbApi}/brands/export?q=${encodeURIComponent(tag)}`)
      assert.ok(csv.text.includes(dbB), 'brand export has the row')
    })

    await check('database: remove (admin) hides the entry; adding again restores its rates', async () => {
      const r = await call('DELETE', `${dbApi}/creators/${dbC}`)
      assert.equal(r.status, 200, JSON.stringify(r.json))
      assert.equal(r.json.removed, 1)
      const gone = await call('GET', `${dbApi}/creators/${dbC}`)
      assert.equal(gone.status, 404)
      assert.equal(gone.json.removed, true)
      assert.equal((await call('GET', `${dbApi}/creators?tag=${encodeURIComponent(tag)}`)).json.total, 0)
      assert.equal((await call('PATCH', `${dbApi}/creators/${dbC}`, { notes: 'x' })).status, 404)
      const back = await call('POST', `${dbApi}/creators`, { lead_id: dbC })
      assert.equal(back.status, 201)
      assert.equal(back.json.restored, true)
      assert.equal((await call('GET', `${dbApi}/creators/${dbC}`)).json.rates.length, 3)
    })

    // ── Mailbox window, brand contacts, lists, Apollo ──
    const probe = await call('GET', '/api/admin/outreach/leads/brands?limit=1')
    const v2 = probe.json?.features?.contacts === true
    let contactBrand = null
    const domain = `${tag}-contacts.invalid` // the contacts brand, also used by the member checks below
    if (!v2) {
      await check('before the contacts/lists migration: old paths keep working, new features answer 409 (never 500)', async () => {
        assert.equal(probe.status, 200)
        assert.equal((await call('GET', '/api/admin/outreach/leads/brands?list=yc&limit=1')).status, 200, 'list filter is ignored')
        const s = await call('GET', '/api/admin/outreach/settings')
        assert.equal(s.status, 200)
        assert.equal(s.json.settings.mailbox_window_hours, null)
        assert.equal((await call('PATCH', '/api/admin/outreach/settings', { mailbox_window_hours: 15 })).status, 409)
        const mb = await call('GET', '/api/admin/outreach/mailboxes')
        assert.equal(mb.status, 200)
        assert.ok(mb.json.mailboxes.every((m) => m.window_hours === null), 'calendar-day limit before the migration')
        const apollo = await call('POST', '/api/admin/outreach/import/apollo', { source: 'apollo.csv', rows: [{ company: 'x', email: 'x@y.co' }], commit: false })
        assert.equal(apollo.status, 409)
        assert.equal((await call('GET', '/api/admin/outreach/dashboard')).json.lists, null)
      })
      skip('mailbox window / contacts / lists / Apollo HTTP checks', 'run supabase/outreach_contacts_lists_migration.sql first')
    } else {
      let originalHours = 15
      await check('mailbox window setting: 12 to 24 hours, admins only; mailboxes report the window', async () => {
        const s = await call('GET', '/api/admin/outreach/settings')
        assert.equal(s.status, 200, JSON.stringify(s.json))
        originalHours = s.json.settings.mailbox_window_hours
        assert.ok(originalHours >= 12 && originalHours <= 24)
        assert.equal((await call('PATCH', '/api/admin/outreach/settings', { mailbox_window_hours: 11 })).status, 400)
        assert.equal((await call('PATCH', '/api/admin/outreach/settings', { mailbox_window_hours: 25 })).status, 400)
        assert.equal((await call('PATCH', '/api/admin/outreach/settings', { mailbox_window_hours: 12.5 })).status, 400)
        const ok = await call('PATCH', '/api/admin/outreach/settings', { mailbox_window_hours: originalHours })
        assert.equal(ok.status, 200, JSON.stringify(ok.json))
        const mb = await call('GET', '/api/admin/outreach/mailboxes')
        assert.ok(mb.json.mailboxes.every((m) => m.window_hours === originalHours), 'every mailbox counts over the window')
      })

      await check('a 1-send mailbox that is full says when its next slot frees up (Karachi time)', async () => {
        if (!mailboxId) {throw new Error('the mailbox from the earlier check is missing')}
        const mb = (await call('GET', '/api/admin/outreach/mailboxes')).json.mailboxes.find((m) => m.id === mailboxId)
        assert.ok(mb, 'test mailbox listed')
        if (mb.sent_today >= mb.daily_limit) {
          assert.ok(mb.next_free_at && Date.parse(mb.next_free_at) > Date.now(), 'next_free_at in the future')
          const lead = await call('POST', '/api/admin/outreach/leads/creators', { name: `${tag} W`, email: `${tag}.w@outreach-check.invalid`, source: 'outreach-check' })
          created.push(['creators', lead.json.lead.lead_id])
          const r = await call('POST', '/api/admin/outreach/actions', { lead_id: lead.json.lead.lead_id, action: 'contacted', channel: 'email', mailbox_id: mailboxId })
          assert.equal(r.status, 409)
          assert.match(r.json.error, /next slot frees at \d\d:\d\d|frees at \d+ \w+ \d\d:\d\d/i)
        }
      })

      await check('brand contacts: the brand\'s own contact becomes the primary contact row', async () => {
        const b = await call('POST', '/api/admin/outreach/leads/brands', { company: `${tag} Contacts`, domain, contact_name: 'Ann Lee', role: 'CMO', email: `ann@${domain}`, source: 'outreach-check' })
        assert.equal(b.status, 201, JSON.stringify(b.json))
        contactBrand = b.json.lead.lead_id
        created.push(['brands', contactBrand])
        const c = await call('GET', `/api/admin/outreach/leads/brands/${contactBrand}/contacts`)
        assert.equal(c.status, 200, JSON.stringify(c.json))
        assert.equal(c.json.contacts.length, 1)
        assert.deepEqual([c.json.contacts[0].first_name, c.json.contacts[0].last_name, c.json.contacts[0].title, c.json.contacts[0].is_primary], ['Ann', 'Lee', 'CMO', true])
      })

      const cbase = () => `/api/admin/outreach/leads/brands/${contactBrand}/contacts`
      let bo = null
      await check('brand contacts: add; an email used by any lead or contact → 409 naming it; DNC → 409; bad values → 400', async () => {
        const r = await call('POST', cbase(), { first_name: 'Bo', title: 'CEO', email: `bo@${domain}`, linkedin: 'linkedin.com/in/bo' })
        assert.equal(r.status, 201, JSON.stringify(r.json))
        bo = r.json.contact
        assert.equal(bo.linkedin, 'https://linkedin.com/in/bo')
        assert.equal(bo.is_primary, false)
        const dupLead = await call('POST', cbase(), { first_name: 'X', email: email1.toUpperCase() })
        assert.equal(dupLead.status, 409, JSON.stringify(dupLead.json))
        assert.match(dupLead.json.error, /Already used by C-\d+/)
        const dupContact = await call('POST', cbase(), { first_name: 'Y', email: `bo@${domain}` })
        assert.equal(dupContact.status, 409)
        const dnc = await call('POST', cbase(), { first_name: 'Z', email: email2 })
        assert.equal(dnc.status, 409, JSON.stringify(dnc.json))
        assert.match(dnc.json.error, /do-not-contact/)
        assert.equal((await call('POST', cbase(), { first_name: 'Q', email: 'nope' })).status, 400)
        assert.equal((await call('POST', cbase(), { title: 'no name' })).status, 400)
        assert.equal((await call('PATCH', `${cbase()}/${bo.id}`, { status: 'replied' })).status, 400, 'status moves through actions')
      })

      await check('one email, one record: a creator lead with a contact\'s email is blocked', async () => {
        const r = await call('POST', '/api/admin/outreach/leads/creators', { name: 'dup', email: `BO@${domain}`, source: 'outreach-check' })
        assert.equal(r.status, 409, JSON.stringify(r.json))
        assert.equal(r.json.duplicates?.[0]?.lead_id, contactBrand)
      })

      await check('actions pick the contact; the brand status follows the furthest-along contact; undo restores both', async () => {
        const c1 = await call('POST', '/api/admin/outreach/actions', { lead_id: contactBrand, action: 'contacted', channel: 'linkedin', contact_id: bo.id })
        assert.equal(c1.status, 200, JSON.stringify(c1.json))
        assert.equal(c1.json.result.contact_id, bo.id)
        assert.equal(c1.json.result.status, 'contacted')
        const list = (await call('GET', cbase())).json.contacts
        assert.equal(list.find((x) => x.id === bo.id).status, 'contacted')
        assert.equal(list.find((x) => x.first_name === 'Ann').status, 'found')
        // No contact given: the server picks the one that was contacted.
        const rep = await call('POST', '/api/admin/outreach/actions', { lead_id: contactBrand, action: 'replied' })
        assert.equal(rep.status, 200, JSON.stringify(rep.json))
        assert.equal(rep.json.result.contact_id, bo.id)
        assert.equal(rep.json.result.status, 'replied')
        const undo = await call('POST', '/api/admin/outreach/actions/undo', { activity_id: rep.json.result.activity_id })
        assert.equal(undo.status, 200, JSON.stringify(undo.json))
        const lead = (await call('GET', `/api/admin/outreach/leads/brands/${contactBrand}`)).json.lead
        assert.equal(lead.status, 'contacted')
        assert.equal((await call('GET', cbase())).json.contacts.find((x) => x.id === bo.id).status, 'contacted')
        const wrong = await call('POST', '/api/admin/outreach/actions', { lead_id: contactBrand, action: 'replied', contact_id: 'not-a-contact' })
        assert.equal(wrong.status, 404)
        const booked = await call('POST', '/api/admin/outreach/actions', { lead_id: contactBrand, action: 'call_booked' })
        assert.equal(booked.json.result.status, 'call_booked')
        const bounce = await call('POST', '/api/admin/outreach/actions', { lead_id: contactBrand, action: 'bounced', contact_id: bo.id })
        assert.equal(bounce.json.result.status, 'call_booked', 'a contact bounce never drops a booked call')
        await call('POST', '/api/admin/outreach/actions/undo', { activity_id: bounce.json.result.activity_id })
      })

      await check('make primary: the brand row shows it; editing the brand email edits the primary contact', async () => {
        assert.equal((await call('PATCH', `${cbase()}/${bo.id}`, { is_primary: true })).status, 200)
        const row = (await call('GET', `/api/admin/outreach/leads/brands?q=${contactBrand}`)).json.leads[0]
        assert.equal(row.contacts.count, 2)
        assert.equal(row.contacts.primary.name, 'Bo')
        assert.equal(row.email, `bo@${domain}`)
        const e = await call('PATCH', `/api/admin/outreach/leads/brands/${contactBrand}`, { email: `bo2@${domain}` })
        assert.equal(e.status, 200, JSON.stringify(e.json))
        const list = (await call('GET', cbase())).json.contacts
        assert.equal(list.find((x) => x.id === bo.id).email, `bo2@${domain}`)
        const taken = await call('PATCH', `/api/admin/outreach/leads/brands/${contactBrand}`, { email: email1 })
        assert.equal(taken.status, 409, JSON.stringify(taken.json))
        assert.ok(taken.json.fields?.email, 'reported on the email field')
      })

      // outreach_contact_soft_delete_migration.sql: removing is a soft delete.
      const softRemove = probe.json?.features?.contactRemoval === true
      await check(softRemove
        ? 'remove a contact (soft): hidden, the other contact becomes primary, its email still blocks duplicates'
        : 'remove a contact: logged, key freed, the other contact becomes primary', async () => {
        assert.equal((await call('DELETE', `${cbase()}/${bo.id}`)).status, 200)
        const list = (await call('GET', cbase())).json.contacts
        assert.equal(list.length, 1, 'removed contact hidden from the list')
        assert.equal(list[0].is_primary, true)
        const row = (await call('GET', `/api/admin/outreach/leads/brands?q=${contactBrand}`)).json.leads[0]
        assert.equal(row.contacts.count, 1, 'removed contact not counted')
        assert.notEqual(row.email, `bo2@${domain}`, 'the brand copy no longer shows the removed contact')
        const dup = await call('GET', `/api/admin/outreach/check-duplicate?type=creator&email=${encodeURIComponent(`bo2@${domain}`)}`)
        assert.equal(dup.status, 200)
        if (softRemove) {
          assert.equal(dup.json.duplicates.length, 1, 'still blocks duplicates')
          assert.equal(dup.json.duplicates[0].contact_removed, true)
          const add = await call('POST', '/api/admin/outreach/leads/creators', { name: 'dup', email: `BO2@${domain}`, source: 'outreach-check' })
          assert.equal(add.status, 409, JSON.stringify(add.json))
          assert.equal(add.json.error, `Previously removed contact of ${contactBrand}`)
          const again = await call('POST', cbase(), { first_name: 'Bo', email: `bo2@${domain}` })
          assert.equal(again.status, 409)
          assert.match(again.json.error, new RegExp(`^Previously removed contact of ${contactBrand}`))
          const keys = await raw('GET', '/api/admin/outreach/export/already-in-sheet')
          assert.ok(keys.text.includes(`bo2@${domain}`), 'stays in already_in_sheet.txt')
          assert.equal((await call('POST', '/api/admin/outreach/actions', { lead_id: contactBrand, action: 'replied', contact_id: bo.id })).status, 404, 'no actions on a removed contact')
          assert.equal((await call('PATCH', `${cbase()}/${bo.id}`, { title: 'x' })).status, 404, 'no edits on a removed contact')
        } else {
          assert.equal(dup.json.duplicates.length, 0, 'the email is free again (hard delete before the migration)')
        }
        const acts = (await call('GET', `/api/admin/outreach/leads/brands/${contactBrand}`)).json.activity.map((a) => a.action)
        assert.ok(['contact_added', 'contact_edited', 'contact_removed'].every((a) => acts.includes(a)), acts.join(','))
      })

      if (softRemove) {
        await check('removed contacts: admins list and restore them (status and email intact), logged', async () => {
          const removed = await call('GET', `${cbase()}?removed=1`)
          assert.equal(removed.status, 200, JSON.stringify(removed.json))
          assert.deepEqual(removed.json.contacts.map((c) => c.id), [bo.id])
          assert.ok(removed.json.contacts[0].deleted_at && removed.json.contacts[0].deleted_by)
          const r = await call('POST', `${cbase()}/${bo.id}/restore`)
          assert.equal(r.status, 200, JSON.stringify(r.json))
          assert.equal(r.json.contact.is_primary, false, 'the active primary stays primary')
          const list = (await call('GET', cbase())).json.contacts
          assert.equal(list.length, 2)
          assert.equal(list.find((c) => c.id === bo.id).email, `bo2@${domain}`)
          assert.equal((await call('POST', `${cbase()}/${bo.id}/restore`)).status, 200, 'restoring twice changes nothing')
          const acts = (await call('GET', `/api/admin/outreach/leads/brands/${contactBrand}`)).json.activity.map((a) => a.action)
          assert.ok(acts.includes('contact_restored'), acts.join(','))
          // Back to one active contact for the checks below.
          assert.equal((await call('DELETE', `${cbase()}/${bo.id}`)).status, 200)
        })
      }

      await check('lists: manual adds land on "manual"; admins change the list; filter by list; bad list → 400', async () => {
        const row = (await call('GET', `/api/admin/outreach/leads/brands?q=${contactBrand}`)).json.leads[0]
        assert.equal(row.list, 'manual')
        assert.equal((await call('GET', `/api/admin/outreach/leads/brands?q=${contactBrand}&list=manual`)).json.total, 1)
        const r = await call('PATCH', `/api/admin/outreach/leads/brands/${contactBrand}`, { list: 'yc' })
        assert.equal(r.status, 200, JSON.stringify(r.json))
        assert.equal((await call('GET', `/api/admin/outreach/leads/brands?q=${contactBrand}&list=yc`)).json.total, 1)
        assert.equal((await call('GET', `/api/admin/outreach/leads/brands?q=${contactBrand}&list=sponsor`)).json.total, 0)
        assert.equal((await call('PATCH', `/api/admin/outreach/leads/brands/${contactBrand}`, { list: 'creators_new' })).status, 400)
        const csv = await raw('GET', `/api/admin/outreach/leads/brands/export?q=${contactBrand}`)
        assert.ok(csv.text.split('\n')[0].includes('list'), 'export has a list column')
      })

      await check('Apollo import: preview writes nothing; commit adds contacts to existing brands, creates "apollo" brands, keeps lists', async () => {
        const rows = [
          { _row: 2, company: `${tag} Contacts`, website: `https://${domain}`, team_size: '11-50', first_name: 'Cy', last_name: 'C', title: 'CTO', email: `cy@${domain}` },
          { _row: 3, company: `${tag} Newco`, website: `${tag}-newco.invalid`, first_name: 'Nia', email: `nia@${tag}-newco.invalid` },
          { _row: 4, company: `${tag} Newco`, website: `${tag}-newco.invalid`, first_name: 'Ned', email: `ned@${tag}-newco.invalid` },
          { _row: 5, company: `${tag} Contacts`, website: domain, first_name: 'Again', email: `ann@${domain}` },
          { _row: 6, company: 'Bad', website: 'javascript:alert(1)', first_name: 'B', email: 'b@x.co' },
          { _row: 7, company: 'X', first_name: 'D', email: email2 },
        ]
        const body = (commit) => ({ source: 'outreach-check', rows, commit })
        const p = await call('POST', '/api/admin/outreach/import/apollo', body(false))
        assert.equal(p.status, 200, JSON.stringify(p.json))
        assert.deepEqual(p.json.counts, { contacts_added: 3, existing_brands: 1, new_brands: 1, duplicates: 1, dnc: 1, errors: 1, not_imported: 0 })
        assert.equal(p.json.report.existing[0].lead_id, contactBrand)
        assert.equal((await call('GET', `/api/admin/outreach/leads/brands?q=${encodeURIComponent(`${tag} Newco`)}`)).json.total, 0, 'preview wrote nothing')
        const c = await call('POST', '/api/admin/outreach/import/apollo', body(true))
        assert.equal(c.status, 200, JSON.stringify(c.json))
        assert.equal(c.json.counts.contacts_added, 3)
        const newco = c.json.report.created[0]
        created.push(['brands', newco.lead_id])
        const nb = (await call('GET', `/api/admin/outreach/leads/brands?q=${newco.lead_id}`)).json.leads[0]
        assert.equal(nb.list, 'apollo')
        assert.equal(nb.contacts.count, 2)
        const existing = (await call('GET', `/api/admin/outreach/leads/brands?q=${contactBrand}`)).json.leads[0]
        assert.equal(existing.list, 'yc', 'Apollo never changes an existing brand\'s list')
        assert.equal(existing.team_size, '11-50', 'empty field filled')
        assert.equal(existing.company, `${tag} Contacts`, 'existing value kept')
        const again = await call('POST', '/api/admin/outreach/import/apollo', body(false))
        assert.equal(again.json.counts.contacts_added, 0)
        assert.equal(again.json.counts.duplicates, 4)
      })

      await check('dashboard: results per list (leads, contacted, replied, reply rate) with a per-person breakdown', async () => {
        const d = await call('GET', '/api/admin/outreach/dashboard')
        assert.equal(d.status, 200)
        assert.ok(Array.isArray(d.json.lists), 'lists present')
        const yc = d.json.lists.find((l) => l.lead_type === 'brand' && l.list === 'yc')
        assert.ok(yc && yc.totals.today.contacted >= 1, 'the yc brand above was contacted today')
        assert.ok(Array.isArray(yc.people) && yc.people.length >= 1)
        assert.ok('reply_rate' in yc.totals.week)
      })
    }

    // Members only reach leads they own (outreach_assignment_migration.sql):
    // hand a test lead to the OUTREACH_TOKEN member before acting as them.
    // Before that migration members reach every lead, so nothing is needed.
    const giveToMember = async (segment, leadId) => {
      const meRes = await fetch(`${BASE_URL}/api/admin/outreach/team`, { headers: { Cookie: `auth_token=${OUTREACH_TOKEN}` } })
      const memberId = (await meRes.json().catch(() => null))?.me?.user_id
      if (!memberId) {throw new Error(`OUTREACH_TOKEN: GET /team returned ${meRes.status}`)}
      const r = await call('POST', `/api/admin/outreach/leads/${segment}/assign`, { mode: 'ids', lead_ids: [leadId], owner_user_id: memberId })
      if (r.status !== 200 && r.status !== 409) {throw new Error(`assigning ${leadId} to the member: ${r.status} ${JSON.stringify(r.json)}`)}
    }

    if (OUTREACH_TOKEN && v2 && contactBrand) {
      await check('members: edit and add contacts, but only admins change a lead\'s list or the mailbox window', async () => {
        await giveToMember('brands', contactBrand)
        const m = (method, p, body) => fetch(`${BASE_URL}${p}`, {
          method, headers: { Cookie: `auth_token=${OUTREACH_TOKEN}`, 'Content-Type': 'application/json' },
          body: body ? JSON.stringify(body) : undefined,
        })
        assert.equal((await m('POST', `/api/admin/outreach/leads/brands/${contactBrand}/contacts`, { first_name: 'Member', email: `member@${domain}` })).status, 201)
        assert.equal((await m('PATCH', `/api/admin/outreach/leads/brands/${contactBrand}`, { list: 'sponsor' })).status, 403)
        assert.equal((await m('PATCH', '/api/admin/outreach/settings', { mailbox_window_hours: 15 })).status, 403)
        if (probe.json?.features?.contactRemoval) {
          // Members remove contacts; only admins see removed ones and restore.
          const added = await (await m('POST', `/api/admin/outreach/leads/brands/${contactBrand}/contacts`, { first_name: 'Temp', email: `temp@${domain}` })).json()
          assert.equal((await m('DELETE', `/api/admin/outreach/leads/brands/${contactBrand}/contacts/${added.contact.id}`)).status, 200)
          assert.equal((await m('GET', `/api/admin/outreach/leads/brands/${contactBrand}/contacts?removed=1`)).status, 403)
          assert.equal((await m('POST', `/api/admin/outreach/leads/brands/${contactBrand}/contacts/${added.contact.id}/restore`)).status, 403)
        }
      })
    }

    if (OUTREACH_TOKEN && dbDirect) {
      const asMember = async (method, urlPath, body) => {
        const res = await fetch(`${BASE_URL}${urlPath}`, {
          method, headers: { Cookie: `auth_token=${OUTREACH_TOKEN}`, 'Content-Type': 'application/json' },
          body: body ? JSON.stringify(body) : undefined,
        })
        const text = await res.text()
        let json = null
        try { json = JSON.parse(text) } catch { /* CSV */ }
        return { status: res.status, json, text }
      }
      await check('members: never see the quality rating, cannot set it or remove entries; can edit the rest', async () => {
        await giveToMember('creators', dbDirect)
        assert.equal((await call('PATCH', `${dbApi}/creators/${dbDirect}`, { quality_rating: 4 })).status, 200)
        const adminRow = await call('GET', `${dbApi}/creators?q=${encodeURIComponent(dbDirect)}`)
        assert.equal(adminRow.json.rows[0].quality_rating, 4)
        const list = await asMember('GET', `${dbApi}/creators?q=${encodeURIComponent(dbDirect)}`)
        assert.equal(list.status, 200, list.text)
        assert.ok(!('quality_rating' in list.json.rows[0]), 'no rating in the member list')
        const detail = await asMember('GET', `${dbApi}/creators/${dbDirect}`)
        assert.ok(!('quality_rating' in detail.json.entry), 'no rating in the member detail')
        assert.ok(!detail.json.activity.some((a) => a.changes && 'quality_rating' in a.changes), 'no rating in member history')
        assert.equal((await asMember('PATCH', `${dbApi}/creators/${dbDirect}`, { quality_rating: 1 })).status, 403)
        assert.equal((await asMember('PATCH', `${dbApi}/creators/${dbDirect}`, { notes: 'member note' })).status, 200)
        assert.equal((await asMember('POST', `${dbApi}/creators/${dbDirect}/rates`, { platform: 'youtube', format: 'short', price: 50 })).status, 201)
        assert.equal((await asMember('DELETE', `${dbApi}/creators/${dbDirect}`)).status, 403)
        const csv = await asMember('GET', `${dbApi}/creators/export?q=${encodeURIComponent(dbDirect)}`)
        assert.ok(!csv.text.split('\n')[0].includes('quality_rating'), 'no rating column for members')
      })
    } else {
      skip('database member checks (rating hidden, no remove)', 'OUTREACH_TOKEN not set in .env.test.local')
    }

    // ── Follow-ups: subject, webmail URL, "contacted via" ──
    const mbList = await call('GET', '/api/admin/outreach/mailboxes')
    const v4 = mbList.json?.features?.webmailUrl === true
    const meId = team.json?.me?.user_id ?? null
    await check(`follow-ups: mailbox webmail URL is checked${v4 ? ' (https added, javascript: refused, empty clears)' : ' (409 before the migration)'}`, async () => {
      const r = await call('POST', '/api/admin/outreach/mailboxes', {
        address: `${tag}.fu@outreach-check.invalid`, start_date: '2026-01-01', is_personal: false, custom_limit: 5,
        ...(v4 ? { webmail_url: 'mail.hostinger.com' } : {}),
      })
      assert.equal(r.status, 201, JSON.stringify(r.json))
      fuMailboxId = r.json.mailbox.id
      const bad = await call('PATCH', `/api/admin/outreach/mailboxes/${fuMailboxId}`, { webmail_url: 'javascript:alert(1)' })
      assert.equal(bad.status, 400, JSON.stringify(bad.json))
      if (v4) {
        assert.equal(r.json.mailbox.webmail_url, 'https://mail.hostinger.com')
        const cleared = await call('PATCH', `/api/admin/outreach/mailboxes/${fuMailboxId}`, { webmail_url: '' })
        assert.equal(cleared.status, 200, JSON.stringify(cleared.json))
        assert.equal(cleared.json.mailbox.webmail_url, null)
      } else {
        const early = await call('PATCH', `/api/admin/outreach/mailboxes/${fuMailboxId}`, { webmail_url: 'mail.hostinger.com' })
        assert.equal(early.status, 409, JSON.stringify(early.json))
        assert.equal(early.json.code, 'outreach_needs_migration')
      }
    })

    let leadF = null
    // Owners must be active team members; ADMIN_TOKEN's account may not be
    // on the team, and then the lead takes the API's default owner.
    const meOnTeam = !!meId && (team.json?.team ?? []).some((t) => t.user_id === meId && t.is_active)
    await check('follow-ups: add creator F', async () => {
      const r = await call('POST', '/api/admin/outreach/leads/creators', {
        name: `${tag} F`, email: `${tag}.f@outreach-check.invalid`, profile_url: `youtube.com/@${tag}F`, source: 'outreach-check',
        ...(meOnTeam ? { owner_user_id: meId } : {}),
      })
      assert.equal(r.status, 201, JSON.stringify(r.json))
      leadF = r.json.lead.lead_id
      created.push(['creators', leadF])
    })

    await check(`follow-ups: Mark contacted ${v4 ? 'stores the subject as one trimmed line' : 'with a subject answers 409 before the migration'}`, async () => {
      const body = { lead_id: leadF, action: 'contacted', channel: 'email', mailbox_id: fuMailboxId, subject: '  Quick  question\nfor you ' }
      const r = await call('POST', '/api/admin/outreach/actions', body)
      if (v4) {
        assert.equal(r.status, 200, JSON.stringify(r.json))
        const detail = (await call('GET', `/api/admin/outreach/leads/creators/${leadF}`)).json
        const row = detail.activity.find((a) => a.id === r.json.result.activity_id)
        assert.equal(row?.subject, 'Quick question for you')
      } else {
        assert.equal(r.status, 409, JSON.stringify(r.json))
        assert.equal(r.json.code, 'outreach_needs_migration')
        const plain = await call('POST', '/api/admin/outreach/actions', { ...body, subject: undefined })
        assert.equal(plain.status, 200, JSON.stringify(plain.json))
      }
    })

    await check('follow-ups: tables filter by the mailbox of the latest send', async () => {
      const r = await call('GET', `/api/admin/outreach/leads/creators?q=${tag}&mailbox=${encodeURIComponent(fuMailboxId)}&limit=200`)
      assert.equal(r.status, 200, JSON.stringify(r.json))
      assert.ok(r.json.leads.some((l) => l.lead_id === leadF), 'lead F is in the mailbox filter')
      assert.ok(r.json.leads.every((l) => l.mailbox_id === fuMailboxId && l.channel === 'email'))
      const other = await call('GET', `/api/admin/outreach/leads/creators?q=${tag}&mailbox=${encodeURIComponent(mailboxId)}&limit=200`)
      assert.ok(!other.json.leads.some((l) => l.lead_id === leadF), 'lead F is not under the other mailbox')
      const dm = await call('GET', `/api/admin/outreach/leads/creators?q=${tag}&channel=linkedin&limit=200`)
      assert.ok(dm.json.leads.every((l) => l.channel === 'linkedin'))
    })

    await check('follow-ups: Today answers 200 and every follow-up row says how the lead was reached', async () => {
      const r = await call('GET', '/api/admin/outreach/today')
      assert.equal(r.status, 200, JSON.stringify(r.json))
      for (const row of [...r.json.followUps.creators, ...r.json.followUps.brands]) {
        assert.ok('contacted' in row, `${row.lead_id} has no contacted info`)
        for (const c of row.due_contacts ?? []) {assert.ok('contacted' in c, `${row.lead_id} contact ${c.id}`)}
      }
    })

    await check('follow-ups: a follow-up with no mailbox given goes from the first mailbox', async () => {
      const r = await call('POST', '/api/admin/outreach/actions', { lead_id: leadF, action: 'followed_up', channel: 'email' })
      assert.equal(r.status, 200, JSON.stringify(r.json))
      assert.equal(r.json.result.mailbox_id, fuMailboxId)
    })

    await check('database: a deleted lead\'s entry is hidden and read-only (404 / 409, never 500)', async () => {
      assert.equal((await call('DELETE', `/api/admin/outreach/leads/creators/${dbC}`)).status, 200)
      assert.equal((await call('GET', `${dbApi}/creators/${dbC}`)).status, 404)
      assert.equal((await call('GET', `${dbApi}/creators?tag=${encodeURIComponent(tag)}`)).json.total, 0)
      const add = await call('POST', `${dbApi}/creators`, { lead_id: dbC })
      assert.equal(add.status, 409, JSON.stringify(add.json))
      const rate = await call('POST', `${dbApi}/creators/${dbC}/rates`, { platform: 'youtube', format: 'short', price: 5 })
      assert.equal(rate.status, 409, JSON.stringify(rate.json))
    })

    if (OUTREACH_TOKEN) {
      const member = (method, urlPath, body) => fetch(`${BASE_URL}${urlPath}`, {
        method, headers: { Cookie: `auth_token=${OUTREACH_TOKEN}`, 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      })
      await check('outreach members get 403 on delete, restore, the Deleted filter and ids=1', async () => {
        for (const [method, p, body] of [
          ['POST', '/api/admin/outreach/leads/creators/delete', { lead_ids: [leadA] }],
          ['POST', '/api/admin/outreach/leads/creators/restore', { lead_ids: [leadD] }],
          ['DELETE', `/api/admin/outreach/leads/creators/${leadA}`],
          ['GET', '/api/admin/outreach/leads/creators?deleted=1'],
          ['GET', '/api/admin/outreach/leads/creators?ids=1'],
        ]) {
          assert.equal((await member(method, p, body)).status, 403, `${method} ${p}`)
        }
      })
    } else {
      skip('outreach member 403 on delete/restore', 'OUTREACH_TOKEN not set in .env.test.local')
    }
  } finally {
    for (const [segment, id] of created) {
      await call('DELETE', `/api/admin/outreach/leads/${segment}/${id}`)
    }
    if (dncId) {await call('DELETE', `/api/admin/outreach/dnc/${dncId}`, { reason: 'outreach-check cleanup' })}
    if (mailboxId) {await call('PATCH', `/api/admin/outreach/mailboxes/${mailboxId}`, { is_active: false })}
    if (fuMailboxId) {await call('PATCH', `/api/admin/outreach/mailboxes/${fuMailboxId}`, { is_active: false })}
    console.log(`\nCleanup: soft-deleted ${created.length} test leads${dncId ? ' and the DNC entry' : ''}${mailboxId ? `, paused mailbox ${tag}@outreach-check.invalid` : ''}${fuMailboxId ? ` and ${tag}.fu@outreach-check.invalid` : ''}.`)
  }
}

// ─── Lead assignment (outreach_assignment_migration.sql) ─────────────────────

async function assignmentChecks() {
  console.log('\nAssignment checks (pure)\n')

  await check('roundRobin: even split in member order, differs by at most one', () => {
    const split = rules.roundRobin(['a', 'b', 'c', 'd', 'e'], ['m1', 'm2'])
    assert.deepEqual(split.get('m1'), ['a', 'c', 'e'])
    assert.deepEqual(split.get('m2'), ['b', 'd'])
    assert.deepEqual(rules.roundRobin([], ['m1']).get('m1'), [])
    assert.equal(rules.roundRobin(['a'], []).size, 0)
  })

  await check('isInterested: creators replied; brands replied or call booked', () => {
    assert.equal(rules.isInterested('creator', 'replied'), true)
    assert.equal(rules.isInterested('creator', 'signed_up'), false)
    assert.equal(rules.isInterested('brand', 'call_booked'), true)
    assert.equal(rules.isInterested('brand', 'won'), false)
    assert.equal(rules.isInterested('brand', null), false)
  })

  await check('isStale: open status and no activity for 7+ days', () => {
    const now = new Date('2026-11-22T12:00:00Z')
    const days = (n) => new Date(now.getTime() - n * 86_400_000).toISOString()
    assert.equal(rules.isStale({ status: 'contacted', last_activity_at: days(8) }, now), true)
    assert.equal(rules.isStale({ status: 'found', last_activity_at: days(7.01) }, now), true)
    assert.equal(rules.isStale({ status: 'contacted', last_activity_at: days(6) }, now), false)
    assert.equal(rules.isStale({ status: 'won', last_activity_at: days(30) }, now), false)
    assert.equal(rules.isStale({ status: 'no_reply', last_activity_at: days(30) }, now), false)
    assert.equal(rules.isStale({ status: 'contacted', last_activity_at: null }, now), false)
  })

  await check('claim: daily cap setting falls back to 100; allowance = min(asked, 25, cap left)', () => {
    assert.equal(rules.claimDailyCap(40), 40)
    assert.equal(rules.claimDailyCap('60'), 60)
    assert.equal(rules.claimDailyCap(0), 100)
    assert.equal(rules.claimDailyCap(5000), 100)
    assert.equal(rules.claimDailyCap(null), 100)
    assert.equal(rules.claimDailyCap(2.5), 100)
    assert.equal(rules.claimAllowance(10, 0, 100), 10)
    assert.equal(rules.claimAllowance(40, 0, 100), 25)
    assert.equal(rules.claimAllowance(10, 95, 100), 5)
    assert.equal(rules.claimAllowance(10, 100, 100), 0)
    assert.equal(rules.claimAllowance(10, 120, 100), 0)
  })

  await check('previouslyLabel: a key the retention job removed (hash only) reads "previously contacted, removed"', () => {
    assert.equal(rules.previouslyLabel({ lead_id: '', removed: true }), 'Previously contacted, removed from the CRM')
    assert.equal(rules.previouslyLabel({ lead_id: 'B-0001', deleted: true }), 'Previously deleted: B-0001')
    assert.equal(rules.previouslyLabel({ lead_id: 'B-0001' }), null)
  })

  await check('importOwner: members always themselves; admins the preview choice (Unassigned too), else the rules', () => {
    const defaults = { priority: 'faizan', creator: 'ahtasham', brand: 'aima' }
    const admin = { userId: 'a', isAdmin: true }
    assert.equal(rules.importOwner('creator', { owner_user_id: 'someone' }, defaults, { userId: 'm', isAdmin: false }), 'm')
    assert.equal(rules.importOwner('creator', { owner_user_id: null }, defaults, { userId: 'm', isAdmin: false }, true), 'm')
    assert.equal(rules.importOwner('creator', { owner_user_id: '' }, defaults, admin), 'ahtasham')
    assert.equal(rules.importOwner('creator', { subscribers: 200_000 }, defaults, admin), 'faizan')
    assert.equal(rules.importOwner('brand', { owner_user_id: null }, defaults, admin), 'aima')
    assert.equal(rules.importOwner('brand', { owner_user_id: 'x' }, defaults, admin), 'x')
    // an explicit Unassigned in the preview stays unassigned, whatever the rules say
    assert.equal(rules.importOwner('creator', { owner_user_id: null, subscribers: 200_000 }, defaults, admin, true), null)
    assert.equal(rules.importOwner('brand', { owner_user_id: '' }, defaults, admin, true), null)
    // rules off: unassigned
    assert.equal(rules.importOwner('brand', {}, { priority: null, creator: null, brand: null }, admin), null)
  })
}

// Members only reach their own leads; only admins assign. Needs ADMIN_TOKEN,
// OUTREACH_TOKEN (member 1) and TEST_OUTREACH_TOKEN_2 (member 2, a second
// outreach account), both members active on the team, and the assignment
// migration. WRITES DATA: test leads (source=outreach-check), soft-deleted
// at the end.
async function assignmentHttpChecks() {
  const fileEnv = loadEnvFile(path.join(REPO_ROOT, '.env.test.local'))
  const getEnv = (k) => process.env[k] ?? fileEnv[k] ?? ''
  const BASE_URL = getEnv('BASE_URL') || 'http://localhost:3000'
  const tokens = { admin: getEnv('ADMIN_TOKEN'), m1: getEnv('OUTREACH_TOKEN'), m2: getEnv('TEST_OUTREACH_TOKEN_2') }
  console.log(`\nAssignment HTTP checks against ${BASE_URL} (writes data)\n`)
  const missing = Object.entries({ ADMIN_TOKEN: tokens.admin, OUTREACH_TOKEN: tokens.m1, TEST_OUTREACH_TOKEN_2: tokens.m2 }).filter(([, v]) => !v).map(([k]) => k)
  if (missing.length > 0) {
    skip('assignment access checks', `${missing.join(', ')} not set in .env.test.local`)
    return
  }

  const as = (who) => async (method, urlPath, body) => {
    const res = await fetch(`${BASE_URL}${urlPath}`, {
      method, headers: { Cookie: `auth_token=${tokens[who]}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    })
    const text = await res.text()
    let json = null
    try { json = JSON.parse(text) } catch { /* CSV or empty */ }
    return { status: res.status, json, text }
  }
  const admin = as('admin')
  const m1 = as('m1')
  const m2 = as('m2')

  const settings = await admin('GET', '/api/admin/outreach/settings').catch(() => null)
  if (!settings) {
    skip('assignment access checks', `no server at ${BASE_URL}; start the dev server first`)
    return
  }
  if (settings.status !== 200 || settings.json?.assignment !== true) {
    skip('assignment access checks', 'run supabase/outreach_assignment_migration.sql first (or ADMIN_TOKEN expired)')
    return
  }

  const ids = {}
  for (const who of ['admin', 'm1', 'm2']) {
    const r = await as(who)('GET', '/api/admin/outreach/team')
    if (r.status !== 200) {
      skip('assignment access checks', `GET /team as ${who} returned ${r.status}; token expired? Ask for a fresh one.`)
      return
    }
    ids[who] = r.json.me.user_id
    const role = r.json.me.role
    if (who !== 'admin' && role !== 'outreach') {
      skip('assignment access checks', `${who === 'm1' ? 'OUTREACH_TOKEN' : 'TEST_OUTREACH_TOKEN_2'} is role ${role}, not outreach`)
      return
    }
    if (who !== 'admin' && !r.json.team.some((t) => t.user_id === ids[who] && t.is_active)) {
      skip('assignment access checks', `${who} is not an active team member`)
      return
    }
  }
  if (ids.m1 === ids.m2) {
    skip('assignment access checks', 'OUTREACH_TOKEN and TEST_OUTREACH_TOKEN_2 belong to the same account')
    return
  }

  const tag = `oa${Date.now()}`
  const created = []
  const api = '/api/admin/outreach/leads/creators'
  try {
    let lead = null
    await check('admin adds a creator lead owned by member 1', async () => {
      const r = await admin('POST', api, { name: `${tag} owned`, profile_url: `https://www.youtube.com/@${tag}owned`, owner_user_id: ids.m1, source: 'outreach-check' })
      assert.equal(r.status, 201, JSON.stringify(r.json))
      lead = r.json.lead.lead_id
      created.push(lead)
      assert.equal(r.json.lead.owner_user_id, ids.m1)
    })
    if (!lead) {return}

    await check('member 1 reads their own lead', async () => {
      assert.equal((await m1('GET', `${api}/${lead}`)).status, 200)
    })

    await check("member 2 can't read, edit, act on, export or add another member's lead (404)", async () => {
      assert.equal((await m2('GET', `${api}/${lead}`)).status, 404, 'GET')
      assert.equal((await m2('PATCH', `${api}/${lead}`, { notes: 'not mine' })).status, 404, 'PATCH')
      assert.equal((await m2('POST', '/api/admin/outreach/actions', { lead_id: lead, action: 'contacted', channel: 'linkedin' })).status, 404, 'action')
      assert.equal((await m2('POST', '/api/admin/outreach/database/creators', { lead_id: lead })).status, 404, 'add to Database')
      const list = await m2('GET', `${api}?owner=${encodeURIComponent(ids.m1)}&q=${tag}`)
      assert.equal(list.status, 200)
      assert.equal(list.json.total, 0, 'owner filter for someone else must be ignored for members')
      const csv = await m2('GET', `${api}/export?owner=${encodeURIComponent(ids.m1)}&q=${tag}`)
      assert.equal(csv.status, 200)
      assert.ok(!csv.text.includes(lead), 'export must not contain the other member\'s lead')
    })

    await check("members can't assign: assign route, auto-split, bulk owner (403), owner edit (403)", async () => {
      assert.equal((await m1('POST', `${api}/assign`, { mode: 'ids', lead_ids: [lead], owner_user_id: ids.m2 })).status, 403, 'assign ids')
      assert.equal((await m2('POST', `${api}/assign`, { mode: 'ids', lead_ids: [lead], owner_user_id: ids.m2 })).status, 403, 'assign to self')
      assert.equal((await m1('POST', `${api}/assign`, { mode: 'split', filter: `q=${tag}`, member_ids: [ids.m1], commit: false })).status, 403, 'split')
      assert.equal((await m1('POST', `${api}/bulk`, { lead_ids: [lead], owner_user_id: ids.m2, reason: 'outreach-check' })).status, 403, 'bulk')
      assert.equal((await m1('PATCH', `${api}/${lead}`, { owner_user_id: ids.m2 })).status, 403, 'owner edit')
      assert.equal((await admin('GET', `${api}/${lead}`)).json.lead.owner_user_id, ids.m1, 'owner unchanged')
    })

    await check('admin reassigns to member 2: logged with who, from, to, when', async () => {
      const r = await admin('POST', `${api}/assign`, { mode: 'ids', lead_ids: [lead], owner_user_id: ids.m2 })
      assert.equal(r.status, 200, JSON.stringify(r.json))
      assert.equal(r.json.updated, 1)
      const got = await admin('GET', `${api}/${lead}`)
      assert.equal(got.json.lead.owner_user_id, ids.m2)
      assert.equal(got.json.lead.assigned_by, ids.admin)
      assert.ok(got.json.lead.assigned_at, 'assigned_at set')
      const row = got.json.activity.find((a) => a.action === 'owner_changed')
      assert.ok(row, 'owner_changed activity row')
      assert.equal(row.user_id, ids.admin)
      assert.deepEqual(row.changes.owner_user_id, { old: ids.m1, new: ids.m2 })
      assert.ok(row.created_at)
      const again = await admin('POST', `${api}/assign`, { mode: 'ids', lead_ids: [lead], owner_user_id: ids.m2 })
      assert.equal(again.json.updated, 0, 'assigning to the same owner changes nothing')
    })

    await check('after the reassign: member 1 gets 404, member 2 reads it', async () => {
      assert.equal((await m1('GET', `${api}/${lead}`)).status, 404)
      assert.equal((await m2('GET', `${api}/${lead}`)).status, 200)
    })

    await check('auto-split: preview writes nothing, save deals round-robin', async () => {
      for (const n of [1, 2, 3]) {
        const r = await admin('POST', api, { name: `${tag} pool ${n}`, profile_url: `https://www.youtube.com/@${tag}pool${n}`, source: 'outreach-check' })
        assert.equal(r.status, 201, JSON.stringify(r.json))
        created.push(r.json.lead.lead_id)
      }
      const pool = created.slice(-3)
      const un = await admin('POST', `${api}/assign`, { mode: 'ids', lead_ids: pool, owner_user_id: null })
      assert.equal(un.json.updated, 3, 'unassigned the pool')
      const body = { mode: 'split', filter: `q=${tag}`, member_ids: [ids.m1, ids.m2] }
      const preview = await admin('POST', `${api}/assign`, { ...body, commit: false })
      assert.equal(preview.status, 200, JSON.stringify(preview.json))
      assert.equal(preview.json.total, 3)
      assert.deepEqual(preview.json.split.map((s) => s.count), [2, 1])
      assert.equal((await admin('GET', `${api}?owner=none&q=${tag}`)).json.total, 3, 'preview wrote nothing')
      const save = await admin('POST', `${api}/assign`, { ...body, commit: true })
      assert.equal(save.status, 200, JSON.stringify(save.json))
      assert.equal(save.json.updated, 3)
      assert.equal((await admin('GET', `${api}?owner=none&q=${tag}`)).json.total, 0)
      assert.equal((await m1('GET', `${api}?q=${tag}%20pool`)).json.total, 2, 'member 1 sees 2')
    })

    await check('stale filter: fresh leads are not stale', async () => {
      const r = await admin('GET', `${api}?stale=1&q=${tag}`)
      assert.equal(r.status, 200)
      assert.equal(r.json.total, 0)
    })
  } finally {
    for (const id of created) {await admin('DELETE', `${api}/${id}`)}
    console.log(`\nCleanup: soft-deleted ${created.length} assignment test leads.`)
  }
}

// "Claim next N" (outreach_claim_migration.sql). Same tokens as the
// assignment checks. SKIPPED when real unassigned open creator leads exist,
// so a test claim never takes a real lead. WRITES DATA: test leads
// (source=outreach-check, soft-deleted at the end) and, for a moment, the
// claim_daily_cap setting (restored at the end).
async function claimHttpChecks() {
  const fileEnv = loadEnvFile(path.join(REPO_ROOT, '.env.test.local'))
  const getEnv = (k) => process.env[k] ?? fileEnv[k] ?? ''
  const BASE_URL = getEnv('BASE_URL') || 'http://localhost:3000'
  const tokens = { admin: getEnv('ADMIN_TOKEN'), m1: getEnv('OUTREACH_TOKEN'), m2: getEnv('TEST_OUTREACH_TOKEN_2') }
  console.log(`\nClaim HTTP checks against ${BASE_URL} (writes data)\n`)
  const missing = Object.entries({ ADMIN_TOKEN: tokens.admin, OUTREACH_TOKEN: tokens.m1, TEST_OUTREACH_TOKEN_2: tokens.m2 }).filter(([, v]) => !v).map(([k]) => k)
  if (missing.length > 0) {
    skip('claim checks', `${missing.join(', ')} not set in .env.test.local`)
    return
  }
  const as = (who) => async (method, urlPath, body) => {
    const res = await fetch(`${BASE_URL}${urlPath}`, {
      method, headers: { Cookie: `auth_token=${tokens[who]}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    })
    let json = null
    try { json = await res.json() } catch { /* empty */ }
    return { status: res.status, json }
  }
  const admin = as('admin')
  const m1 = as('m1')
  const m2 = as('m2')
  const api = '/api/admin/outreach/leads/creators'

  const pool = await admin('GET', '/api/admin/outreach/claim?type=creator').catch(() => null)
  if (!pool) {
    skip('claim checks', `no server at ${BASE_URL}; start the dev server first`)
    return
  }
  if (pool.status === 409) {
    skip('claim checks', 'run supabase/outreach_claim_migration.sql first')
    return
  }
  if (pool.status !== 200) {
    skip('claim checks', `GET /claim as admin returned ${pool.status}; ADMIN_TOKEN expired?`)
    return
  }
  if (pool.json.available > 0) {
    skip('claim checks', `${pool.json.available} real unassigned creator leads exist; a test claim would take them`)
    return
  }
  const ids = {}
  for (const [who, call] of [['m1', m1], ['m2', m2]]) {
    const r = await call('GET', '/api/admin/outreach/team')
    if (r.status !== 200 || r.json?.me?.role !== 'outreach') {
      skip('claim checks', `${who} token is not a working outreach account (status ${r.status})`)
      return
    }
    ids[who] = r.json.me.user_id
    const s = await call('GET', '/api/admin/outreach/claim?type=creator')
    if (s.status !== 200 || s.json.remaining_today < 4) {
      skip('claim checks', `${who} has fewer than 4 claims left today`)
      return
    }
  }

  const settings = await admin('GET', '/api/admin/outreach/settings')
  const originalCap = settings.json?.settings?.claim_daily_cap ?? 100
  const tag = `ocl${Date.now()}`
  const created = []
  const makePool = async (n, label) => {
    const made = []
    for (let i = 1; i <= n; i += 1) {
      const r = await admin('POST', api, { name: `${tag} ${label} ${i}`, profile_url: `https://www.youtube.com/@${tag}${label}${i}`, source: 'outreach-check' })
      assert.equal(r.status, 201, JSON.stringify(r.json))
      created.push(r.json.lead.lead_id)
      made.push(r.json.lead.lead_id)
    }
    const un = await admin('POST', `${api}/assign`, { mode: 'ids', lead_ids: made, owner_user_id: null })
    assert.equal(un.json?.updated, n, `unassigning the pool: ${JSON.stringify(un.json)}`)
    return made
  }

  try {
    await check('members see a count of the pool, never the leads', async () => {
      const r = await m1('GET', '/api/admin/outreach/claim?type=creator')
      assert.equal(r.status, 200)
      assert.deepEqual(Object.keys(r.json).sort(), ['available', 'cap', 'claimed_today', 'enabled', 'max_per_claim', 'remaining_today'])
      assert.equal((await m1('GET', `${api}?owner=none&q=${tag}`)).json?.total ?? 0, 0, 'the unassigned list is never theirs')
    })

    await check('two concurrent claims never get the same lead', async () => {
      const poolIds = await makePool(6, 'race')
      const [a, b] = await Promise.all([
        m1('POST', '/api/admin/outreach/claim', { lead_type: 'creator', count: 4 }),
        m2('POST', '/api/admin/outreach/claim', { lead_type: 'creator', count: 4 }),
      ])
      assert.equal(a.status, 200, JSON.stringify(a.json))
      assert.equal(b.status, 200, JSON.stringify(b.json))
      const overlap = a.json.lead_ids.filter((id) => b.json.lead_ids.includes(id))
      assert.deepEqual(overlap, [], 'no lead claimed twice')
      assert.equal(a.json.claimed + b.json.claimed, 6, `claimed ${a.json.claimed} + ${b.json.claimed}`)
      assert.deepEqual([...a.json.lead_ids, ...b.json.lead_ids].sort(), [...poolIds].sort())
      for (const [res, owner] of [[a, ids.m1], [b, ids.m2]]) {
        for (const id of res.json.lead_ids) {
          const got = await admin('GET', `${api}/${id}`)
          assert.equal(got.json.lead.owner_user_id, owner, `${id} owner`)
          assert.equal(got.json.lead.assigned_by, owner, `${id} assigned_by = the member`)
          const row = got.json.activity.find((x) => x.action === 'owner_changed' && x.changes?.rule?.new === 'claim')
          assert.ok(row, `${id}: owner_changed row with rule claim`)
          assert.equal(row.user_id, owner)
        }
      }
    })

    await check('the per-claim max holds (26 refused) and admins claim nothing', async () => {
      assert.equal((await m1('POST', '/api/admin/outreach/claim', { lead_type: 'creator', count: 26 })).status, 400)
      assert.equal((await m1('POST', '/api/admin/outreach/claim', { lead_type: 'creator', count: 0 })).status, 400)
      assert.equal((await admin('POST', '/api/admin/outreach/claim', { lead_type: 'creator', count: 1 })).status, 403)
    })

    await check('the daily cap holds: a claim is cut to what is left, then refused', async () => {
      const used = (await m1('GET', '/api/admin/outreach/claim?type=creator')).json.claimed_today
      const set = await admin('PATCH', '/api/admin/outreach/settings', { claim_daily_cap: used + 1 })
      assert.equal(set.status, 200, JSON.stringify(set.json))
      await makePool(2, 'cap')
      const first = await m1('POST', '/api/admin/outreach/claim', { lead_type: 'creator', count: 2 })
      assert.equal(first.status, 200, JSON.stringify(first.json))
      assert.equal(first.json.claimed, 1, 'only 1 left under the cap')
      const second = await m1('POST', '/api/admin/outreach/claim', { lead_type: 'creator', count: 1 })
      assert.equal(second.status, 409, JSON.stringify(second.json))
      assert.equal(second.json.code, 'outreach_claim_cap')
    })

    await check('admins still reassign a claimed lead', async () => {
      const claimed = (await admin('GET', `${api}?owner=${encodeURIComponent(ids.m1)}&q=${tag}`)).json.leads[0]?.lead_id
      assert.ok(claimed, 'a lead member 1 claimed')
      const r = await admin('POST', `${api}/assign`, { mode: 'ids', lead_ids: [claimed], owner_user_id: ids.m2 })
      assert.equal(r.status, 200, JSON.stringify(r.json))
      assert.equal((await admin('GET', `${api}/${claimed}`)).json.lead.owner_user_id, ids.m2)
      assert.equal((await m1('GET', `${api}/${claimed}`)).status, 404, 'member 1 no longer reaches it')
    })
  } finally {
    await admin('PATCH', '/api/admin/outreach/settings', { claim_daily_cap: originalCap })
    for (const id of created) {await admin('DELETE', `${api}/${id}`)}
    console.log(`\nCleanup: soft-deleted ${created.length} claim test leads, daily cap back to ${originalCap}.`)
  }
}

// Import owner routing follows the Team page rules. Needs ADMIN_TOKEN and
// OUTREACH_TOKEN (an active outreach member, used as the Priority person).
// WRITES DATA: changes the Team page owner rules for the run (restored at the
// end) and imports test leads (source=outreach-check), soft-deleted after.
async function importOwnerHttpChecks() {
  const fileEnv = loadEnvFile(path.join(REPO_ROOT, '.env.test.local'))
  const getEnv = (k) => process.env[k] ?? fileEnv[k] ?? ''
  const BASE_URL = getEnv('BASE_URL') || 'http://localhost:3000'
  const tokens = { admin: getEnv('ADMIN_TOKEN'), m1: getEnv('OUTREACH_TOKEN') }
  console.log(`\nImport owner HTTP checks against ${BASE_URL} (writes data)\n`)
  const missing = Object.entries({ ADMIN_TOKEN: tokens.admin, OUTREACH_TOKEN: tokens.m1 }).filter(([, v]) => !v).map(([k]) => k)
  if (missing.length > 0) {
    skip('import owner checks', `${missing.join(', ')} not set in .env.test.local`)
    return
  }
  const as = (who) => async (method, urlPath, body) => {
    const res = await fetch(`${BASE_URL}${urlPath}`, {
      method, headers: { Cookie: `auth_token=${tokens[who]}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    })
    let json = null
    try { json = await res.json() } catch { /* empty */ }
    return { status: res.status, json }
  }
  const admin = as('admin')
  const m1 = as('m1')

  const settings = await admin('GET', '/api/admin/outreach/settings').catch(() => null)
  if (!settings) {
    skip('import owner checks', `no server at ${BASE_URL}; start the dev server first`)
    return
  }
  if (settings.status !== 200 || !settings.json?.assignment) {
    skip('import owner checks', `GET /settings returned ${settings.status}; run outreach_assignment_migration.sql (or ADMIN_TOKEN expired)`)
    return
  }
  const me1 = await m1('GET', '/api/admin/outreach/team')
  if (me1.status !== 200 || me1.json?.me?.role !== 'outreach') {
    skip('import owner checks', `OUTREACH_TOKEN is not a working outreach account (status ${me1.status})`)
    return
  }
  const memberId = me1.json.me.user_id
  const original = settings.json.assign ?? {}
  const setRules = (r) => admin('PATCH', '/api/admin/outreach/settings', {
    assign_priority_creator_owner: r.priority ?? null, assign_creator_owner: r.creator ?? null, assign_brand_owner: r.brand ?? null,
  })

  const tag = `oio${Date.now()}`
  const created = []
  // Rows as the import page builds them from a finder file's raw columns.
  const headers = ['channel_name', 'channel_url', 'subscribers', 'does_sponsorships']
  const mapping = rules.defaultMapping('creator', headers)
  const creatorRows = (label, owner) => [
    ['big', '150000', 'No'], ['sponsor', '5000', 'Yes'], ['small', '5000', 'No'],
  ].map(([kind, subs, sp], i) => ({
    ...rules.mapRow('creator', headers, [`${tag} ${label} ${kind}`, `https://www.youtube.com/@${tag}${label}${kind}`, subs, sp], mapping, i + 2, { platform: 'youtube' }).lead,
    ...(owner ? owner : {}),
  }))
  const importAs = async (call, leadType, rows) => {
    const r = await call('POST', '/api/admin/outreach/import/commit', { lead_type: leadType, source: 'outreach-check', rows })
    assert.equal(r.status, 200, JSON.stringify(r.json))
    assert.equal(r.json.inserted, rows.length, JSON.stringify(r.json.skipped))
  }
  // Owner by lead name, read as the admin.
  const owners = async (segment, q) => {
    const r = await admin('GET', `/api/admin/outreach/leads/${segment}?q=${encodeURIComponent(q)}&limit=50`)
    assert.equal(r.status, 200, JSON.stringify(r.json))
    const out = {}
    for (const l of r.json.leads) {
      created.push([segment, l.lead_id])
      out[(l.name ?? l.company ?? '').split(' ').pop()] = l.owner_user_id ?? null
    }
    return out
  }

  try {
    await check('admin import, every rule off: creators and brands stay unassigned', async () => {
      assert.equal((await setRules({})).status, 200)
      await importAs(admin, 'creator', creatorRows('off'))
      await importAs(admin, 'brand', [{ _row: 2, company: `${tag} off brand`, domain: `${tag}-off.example` }])
      assert.deepEqual(await owners('creators', `${tag} off`), { big: null, sponsor: null, small: null })
      assert.deepEqual(await owners('brands', `${tag} off`), { brand: null })
    })

    await check('priority rule on: 100K+ and sponsorship creators go to that person, others stay unassigned', async () => {
      assert.equal((await setRules({ priority: memberId })).status, 200)
      await importAs(admin, 'creator', creatorRows('prio'))
      await importAs(admin, 'brand', [{ _row: 2, company: `${tag} prio brand`, domain: `${tag}-prio.example` }])
      assert.deepEqual(await owners('creators', `${tag} prio`), { big: memberId, sponsor: memberId, small: null })
      assert.deepEqual(await owners('brands', `${tag} prio`), { brand: null }, 'brands never use the priority rule')
    })

    await check('explicit Unassigned in the preview stays unassigned (priority rule on)', async () => {
      await importAs(admin, 'creator', creatorRows('pick', { owner_user_id: null, owner_set: true }))
      assert.deepEqual(await owners('creators', `${tag} pick`), { big: null, sponsor: null, small: null })
    })

    await check('member import: every row is theirs, whatever the preview or the rules say', async () => {
      assert.equal((await setRules({})).status, 200)
      await importAs(m1, 'creator', creatorRows('member', { owner_user_id: null, owner_set: true }))
      assert.deepEqual(await owners('creators', `${tag} member`), { big: memberId, sponsor: memberId, small: memberId })
    })
  } finally {
    const restored = await setRules(original)
    for (const [segment, id] of created) {await admin('DELETE', `/api/admin/outreach/leads/${segment}/${id}`, { reason: 'outreach-check cleanup' })}
    console.log(`\nCleanup: soft-deleted ${created.length} import test leads, owner rules restored (${restored.status}).`)
  }
}

// "Permanently delete (allow re-import)": a purged soft-deleted brand's
// domain imports again; a do-not-contact domain stays blocked. Needs
// SUPER_ADMIN_TOKEN (ADMIN_TOKEN adds the plain-admin 403) and
// outreach_purge_migration.sql. WRITES DATA: two test brands and one DNC
// domain; the re-imported brand is purged and the DNC entry removed after.
async function purgeHttpChecks() {
  const fileEnv = loadEnvFile(path.join(REPO_ROOT, '.env.test.local'))
  const getEnv = (k) => process.env[k] ?? fileEnv[k] ?? ''
  const BASE_URL = getEnv('BASE_URL') || 'http://localhost:3000'
  const tokens = { super: getEnv('SUPER_ADMIN_TOKEN'), admin: getEnv('ADMIN_TOKEN') }
  console.log(`\nPurge HTTP checks against ${BASE_URL} (writes data)\n`)
  if (!tokens.super) {
    skip('purge checks', 'SUPER_ADMIN_TOKEN not set in .env.test.local')
    return
  }
  const as = (who) => async (method, urlPath, body) => {
    const res = await fetch(`${BASE_URL}${urlPath}`, {
      method, headers: { Cookie: `auth_token=${tokens[who]}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    })
    let json = null
    try { json = await res.json() } catch { /* empty */ }
    return { status: res.status, json }
  }
  const sup = as('super')
  const api = '/api/admin/outreach/leads/brands'
  const purge = (ids, commit) => sup('POST', `${api}/purge`, { lead_ids: ids, commit })

  const probe = await purge(['B-0000'], false).catch(() => null)
  if (!probe) {
    skip('purge checks', `no server at ${BASE_URL}; start the dev server first`)
    return
  }
  if (probe.status === 409) {
    skip('purge checks', 'run supabase/outreach_purge_migration.sql first')
    return
  }
  if (probe.status !== 200) {
    skip('purge checks', `purge dry run as super admin returned ${probe.status}; SUPER_ADMIN_TOKEN expired?`)
    return
  }

  const tag = `opg${Date.now()}`
  const domainA = `${tag}-a.example`
  const domainB = `${tag}-dnc.example`
  let dncId = null
  const leftovers = [] // purged at the end
  const makeBrand = async (company, domain) => {
    const r = await sup('POST', api, { company, domain, source: 'outreach-check' })
    assert.equal(r.status, 201, JSON.stringify(r.json))
    return r.json.lead.lead_id
  }

  try {
    let idA = null
    let idB = null
    await check('purge setup: two brands, one domain on the do-not-contact list, both soft-deleted', async () => {
      idA = await makeBrand(`${tag} A`, domainA)
      idB = await makeBrand(`${tag} B`, domainB)
      const d = await sup('POST', '/api/admin/outreach/dnc', { key_type: 'domain', value: domainB, reason: 'other' })
      assert.equal(d.status, 201, JSON.stringify(d.json))
      dncId = d.json.entry.id
      const del = await sup('POST', `${api}/delete`, { lead_ids: [idA, idB] })
      assert.equal(del.status, 200, JSON.stringify(del.json))
      const pre = await sup('POST', '/api/admin/outreach/import/preview', { lead_type: 'brand', rows: [{ _row: 2, company: `${tag} A again`, domain: domainA }] })
      assert.equal(pre.json.rows[0].status, 'duplicate', 'a soft-deleted brand still blocks its domain')
    })

    await check('purge: plain admins and live (not deleted) brands are refused or skipped', async () => {
      if (tokens.admin) {
        const r = await as('admin')('POST', `${api}/purge`, { lead_ids: [idA], commit: false })
        assert.equal(r.status, 403, `plain admin got ${r.status}`)
      }
      const live = await makeBrand(`${tag} live`, `${tag}-live.example`)
      leftovers.push(live)
      const r = await purge([live], true)
      assert.equal(r.status, 200, JSON.stringify(r.json))
      assert.equal(r.json.purge.brands, 0)
      assert.equal(r.json.purge.skipped_not_deleted, 1)
      assert.equal((await sup('GET', `${api}/${live}`)).status, 200, 'a live brand is never purged')
    })

    await check('purge dry run counts and changes nothing; commit deletes both', async () => {
      const dry = await purge([idA, idB], false)
      assert.equal(dry.status, 200, JSON.stringify(dry.json))
      assert.equal(dry.json.purge.brands, 2)
      assert.equal(dry.json.purge.dnc_blocked, 1)
      assert.ok(dry.json.purge.activity_unlinked >= 2, 'one deleted row per brand')
      assert.equal((await sup('GET', `${api}/${idA}`)).status, 200, 'still there after the dry run')
      const done = await purge([idA, idB], true)
      assert.equal(done.status, 200, JSON.stringify(done.json))
      assert.equal(done.json.purge.brands, 2)
      assert.equal((await sup('GET', `${api}/${idA}`)).status, 404, 'gone after the purge')
    })

    await check('after the purge the same domain imports again; the do-not-contact domain stays blocked', async () => {
      const rows = [
        { _row: 2, company: `${tag} A again`, domain: domainA },
        { _row: 3, company: `${tag} B again`, domain: domainB },
      ]
      const r = await sup('POST', '/api/admin/outreach/import/commit', { lead_type: 'brand', source: 'outreach-check', rows })
      assert.equal(r.status, 200, JSON.stringify(r.json))
      assert.equal(r.json.inserted, 1, JSON.stringify(r.json.skipped))
      assert.equal(r.json.skipped.length, 1)
      assert.equal(r.json.skipped[0].row, 3)
      assert.match(r.json.skipped[0].reason, /do-not-contact|do not contact|dnc/i)
      const found = await sup('GET', `${api}?q=${encodeURIComponent(`${tag} A again`)}`)
      const lead = found.json.leads.find((l) => l.domain_norm === domainA || (l.domain ?? '').includes(domainA))
      assert.ok(lead, 're-imported brand not found')
      leftovers.push(lead.lead_id)
    })
  } finally {
    if (leftovers.length > 0) {
      await sup('POST', `${api}/delete`, { lead_ids: leftovers })
      await purge(leftovers, true)
    }
    if (dncId) {await sup('DELETE', `/api/admin/outreach/dnc/${dncId}`, { reason: 'outreach-check cleanup' })}
    console.log(`\nCleanup: purged ${leftovers.length} test brands${dncId ? ', removed the test DNC domain' : ''}.`)
  }
}

// Retention v2 (outreach_retention_v2_migration.sql): dashboard list stats
// survive a purge (tombstones), and keys the retention job removed are
// remembered as SHA-256 hashes that block imports and manual adds. Retention
// only runs live from the cron, so the hash rows are planted directly with
// the service-role key from .env.local (SUPABASE_SERVICE_ROLE_KEY) and
// removed after. Needs SUPER_ADMIN_TOKEN. WRITES DATA.
async function retentionV2HttpChecks() {
  const fileEnv = { ...loadEnvFile(path.join(REPO_ROOT, '.env.local')), ...loadEnvFile(path.join(REPO_ROOT, '.env.test.local')) }
  const getEnv = (k) => process.env[k] ?? fileEnv[k] ?? ''
  const BASE_URL = getEnv('BASE_URL') || 'http://localhost:3000'
  console.log(`\nRetention v2 HTTP checks against ${BASE_URL} (writes data)\n`)
  const SUPER = getEnv('SUPER_ADMIN_TOKEN')
  if (!SUPER) {
    skip('retention v2 checks', 'SUPER_ADMIN_TOKEN not set in .env.test.local')
    return
  }
  const sup = async (method, urlPath, body) => {
    const res = await fetch(`${BASE_URL}${urlPath}`, {
      method, headers: { Cookie: `auth_token=${SUPER}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    })
    let json = null
    try { json = await res.json() } catch { /* empty */ }
    return { status: res.status, json }
  }
  const dry = await sup('GET', '/api/admin/outreach/retention').catch(() => null)
  if (!dry) {
    skip('retention v2 checks', `no server at ${BASE_URL}; start the dev server first`)
    return
  }
  if (dry.status !== 200 || dry.json?.retention?.key_hashes_expired === undefined) {
    skip('retention v2 checks', `run supabase/outreach_retention_v2_migration.sql first (dry run answered ${dry.status})`)
    return
  }

  await check('retention dry run reports unlinked activity and expiring key hashes, writes nothing', async () => {
    assert.equal(dry.json.retention.dry_run, true)
    assert.equal(typeof dry.json.retention.key_hashes_expired, 'number')
  })

  const api = '/api/admin/outreach/leads/brands'
  const tag = `orv${Date.now()}`
  const leftovers = []
  const brandLeads = async () => {
    const r = await sup('GET', '/api/admin/outreach/dashboard')
    assert.equal(r.status, 200, JSON.stringify(r.json))
    const res = (r.json.lists ?? []).find((x) => x.lead_type === 'brand' && x.list === 'manual')
    return res ? res.totals.month.leads : 0
  }

  try {
    await check('dashboard list stats do not change when a deleted brand is permanently deleted', async () => {
      const before = await brandLeads()
      const made = await sup('POST', api, { company: `${tag} stats`, domain: `${tag}-stats.example`, source: 'outreach-check' })
      assert.equal(made.status, 201, JSON.stringify(made.json))
      const id = made.json.lead.lead_id
      assert.equal((await sup('POST', `${api}/delete`, { lead_ids: [id] })).status, 200)
      const withLead = await brandLeads()
      assert.equal(withLead, before + 1, 'a new brand counts as added this month')
      const purged = await sup('POST', `${api}/purge`, { lead_ids: [id], commit: true })
      assert.equal(purged.status, 200, JSON.stringify(purged.json))
      assert.equal(purged.json.purge.brands, 1)
      assert.equal(await brandLeads(), withLead, 'the purged brand still counts (tombstone)')
    })

    const url = getEnv('NEXT_PUBLIC_SUPABASE_URL')
    const key = getEnv('SUPABASE_SERVICE_ROLE_KEY')
    if (!url || !key) {
      skip('hashed key checks', 'NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not in .env.local')
      return
    }
    const { createClient } = await import('@supabase/supabase-js')
    const db = createClient(url, key, { auth: { persistSession: false } })
    const { createHash } = await import('node:crypto')
    const sha = (v) => createHash('sha256').update(v, 'utf8').digest('hex')
    const blocked = `${tag}-gone.example`
    const expired = `${tag}-old.example`
    const planted = [
      { key_type: 'domain', key_hash: sha(blocked), lead_type: 'brand', expires_at: new Date(Date.now() + 86_400_000).toISOString() },
      { key_type: 'domain', key_hash: sha(expired), lead_type: 'brand', expires_at: new Date(Date.now() - 86_400_000).toISOString() },
    ]
    try {
      await check('hashed key: plant two removed domains (one expired)', async () => {
        const { error } = await db.from('outreach_key_hashes').insert(planted)
        assert.equal(error, null, error?.message)
      })

      await check('hashed key: import preview and commit treat it as "previously contacted, removed"', async () => {
        const rows = [{ _row: 2, company: `${tag} gone`, domain: blocked }]
        const pre = await sup('POST', '/api/admin/outreach/import/preview', { lead_type: 'brand', rows })
        assert.equal(pre.status, 200, JSON.stringify(pre.json))
        assert.equal(pre.json.rows[0].status, 'duplicate')
        assert.match(pre.json.rows[0].reasons.join(' '), /previously contacted, removed/i)
        const com = await sup('POST', '/api/admin/outreach/import/commit', { lead_type: 'brand', source: 'outreach-check', rows })
        assert.equal(com.status, 200, JSON.stringify(com.json))
        assert.equal(com.json.inserted, 0)
      })

      await check('hashed key: manual add answers 409; the database refuses a direct insert too', async () => {
        const r = await sup('POST', api, { company: `${tag} gone`, domain: blocked, source: 'outreach-check' })
        assert.equal(r.status, 409, JSON.stringify(r.json))
        assert.match(r.json.error, /previously contacted/i)
        const { error } = await db.from('outreach_brands').insert({ company: `${tag} gone`, domain: blocked, source: 'outreach-check' })
        assert.ok(error, 'the guard trigger refused it')
        assert.equal(error.message, 'outreach_previously_removed')
      })

      await check('hashed key: an expired hash no longer blocks', async () => {
        const r = await sup('POST', api, { company: `${tag} old`, domain: expired, source: 'outreach-check' })
        assert.equal(r.status, 201, JSON.stringify(r.json))
        leftovers.push(r.json.lead.lead_id)
      })

      await check('"allow re-import" purge writes no key hash', async () => {
        const made = await sup('POST', api, { company: `${tag} nohash`, domain: `${tag}-nohash.example`, source: 'outreach-check' })
        assert.equal(made.status, 201, JSON.stringify(made.json))
        const id = made.json.lead.lead_id
        await sup('POST', `${api}/delete`, { lead_ids: [id] })
        assert.equal((await sup('POST', `${api}/purge`, { lead_ids: [id], commit: true })).json.purge.brands, 1)
        const { data } = await db.from('outreach_key_hashes').select('key_hash').eq('key_hash', sha(`${tag}-nohash.example`))
        assert.equal((data ?? []).length, 0)
      })
    } finally {
      await db.from('outreach_key_hashes').delete().in('key_hash', planted.map((p) => p.key_hash))
    }
  } finally {
    if (leftovers.length > 0) {
      await sup('POST', `${api}/delete`, { lead_ids: leftovers })
      await sup('POST', `${api}/purge`, { lead_ids: leftovers, commit: true })
    }
    console.log(`\nCleanup: planted hashes removed, ${leftovers.length + 2} test brands purged (re-import purge, no hashes).`)
  }
}

// Fingerprints v3 (outreach_fingerprint_migration.sql): only contacted
// leads / contacts get a key hash (outreach_fingerprint_keys(), read here
// through the service-role key), and an expired hash goes even when its key
// is on the do-not-contact list (seen in the retention dry run's count).
// Needs SUPER_ADMIN_TOKEN and the service-role key in .env.local.
// WRITES DATA: test leads (deleted after), one DNC domain and one planted
// hash (removed after).
async function fingerprintHttpChecks() {
  const fileEnv = { ...loadEnvFile(path.join(REPO_ROOT, '.env.local')), ...loadEnvFile(path.join(REPO_ROOT, '.env.test.local')) }
  const getEnv = (k) => process.env[k] ?? fileEnv[k] ?? ''
  const BASE_URL = getEnv('BASE_URL') || 'http://localhost:3000'
  console.log(`\nFingerprint HTTP checks against ${BASE_URL} (writes data)\n`)
  const SUPER = getEnv('SUPER_ADMIN_TOKEN')
  const url = getEnv('NEXT_PUBLIC_SUPABASE_URL')
  const key = getEnv('SUPABASE_SERVICE_ROLE_KEY')
  if (!SUPER || !url || !key) {
    skip('fingerprint checks', 'needs SUPER_ADMIN_TOKEN (.env.test.local) and NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY (.env.local)')
    return
  }
  const { createClient } = await import('@supabase/supabase-js')
  const db = createClient(url, key, { auth: { persistSession: false } })
  const { data: version } = await db.rpc('outreach_schema_version')
  if (!(Number(version) >= 10)) {
    skip('fingerprint checks', `run supabase/outreach_fingerprint_migration.sql first (schema ${version ?? 'unknown'})`)
    return
  }
  const sup = async (method, urlPath, body) => {
    const res = await fetch(`${BASE_URL}${urlPath}`, {
      method, headers: { Cookie: `auth_token=${SUPER}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    })
    let json = null
    try { json = await res.json() } catch { /* empty */ }
    return { status: res.status, json }
  }
  if (!(await sup('GET', '/api/admin/outreach/retention').catch(() => null))) {
    skip('fingerprint checks', `no server at ${BASE_URL}; start the dev server first`)
    return
  }
  const { createHash } = await import('node:crypto')
  const sha = (v) => createHash('sha256').update(v, 'utf8').digest('hex')
  const fingerprints = async (leadType, ids) => {
    const { data, error } = await db.rpc('outreach_fingerprint_keys', { p_lead_type: leadType, p_lead_ids: ids })
    assert.equal(error, null, error?.message)
    return (data ?? []).map((k) => `${k.key_type}:${k.key_value}`).sort()
  }
  const keysOf = async (leadType, id) => {
    const { data, error } = await db.from('outreach_keys').select('key_type, key_value, contact_id').eq('lead_type', leadType).eq('lead_id', id)
    assert.equal(error, null, error?.message)
    return data ?? []
  }

  const tag = `ofp${Date.now()}`
  const creators = []
  const brands = []
  let dncId = null
  const dncDomain = `${tag}-dnc.example`
  const plantedHash = sha(dncDomain)
  try {
    await check('fingerprints: a never-contacted creator has none; a contacted one has its keys', async () => {
      const a = await sup('POST', '/api/admin/outreach/leads/creators', { name: `${tag} quiet`, profile_url: `https://youtube.com/@${tag}quiet`, source: 'outreach-check' })
      assert.equal(a.status, 201, JSON.stringify(a.json))
      const b = await sup('POST', '/api/admin/outreach/leads/creators', { name: `${tag} reached`, profile_url: `https://youtube.com/@${tag}reached`, source: 'outreach-check' })
      assert.equal(b.status, 201, JSON.stringify(b.json))
      const quiet = a.json.lead.lead_id
      const reached = b.json.lead.lead_id
      creators.push(quiet, reached)
      assert.ok((await keysOf('creator', quiet)).length > 0, 'the quiet creator holds keys')
      assert.deepEqual(await fingerprints('creator', [quiet]), [])
      const act = await sup('POST', '/api/admin/outreach/actions', { lead_id: reached, action: 'contacted', channel: 'linkedin' })
      assert.equal(act.status, 200, JSON.stringify(act.json))
      const expected = (await keysOf('creator', reached)).map((k) => `${k.key_type}:${k.key_value}`).sort()
      assert.ok(expected.length > 0)
      assert.deepEqual(await fingerprints('creator', creators), expected)
    })

    await check('fingerprints: a never-contacted brand has none; once one contact is reached, the domain and only that contact\'s email', async () => {
      const domain = `${tag}-brand.example`
      const made = await sup('POST', '/api/admin/outreach/leads/brands', { company: `${tag} Brand`, domain, contact_name: 'Ann Lee', email: `ann@${domain}`, source: 'outreach-check' })
      assert.equal(made.status, 201, JSON.stringify(made.json))
      const id = made.json.lead.lead_id
      brands.push(id)
      const bo = await sup('POST', `/api/admin/outreach/leads/brands/${id}/contacts`, { first_name: 'Bo', email: `bo@${domain}`, linkedin: `linkedin.com/in/${tag}bo` })
      assert.equal(bo.status, 201, JSON.stringify(bo.json))
      assert.deepEqual(await fingerprints('brand', [id]), [])
      const act = await sup('POST', '/api/admin/outreach/actions', { lead_id: id, action: 'contacted', channel: 'linkedin', contact_id: bo.json.contact.id })
      assert.equal(act.status, 200, JSON.stringify(act.json))
      const got = await fingerprints('brand', [id])
      assert.ok(got.includes(`domain:${domain}`), JSON.stringify(got))
      assert.ok(got.includes(`email:bo@${domain}`), JSON.stringify(got))
      assert.ok(!got.includes(`email:ann@${domain}`), 'Ann was never contacted')
    })

    await check('fingerprints: an expired hash counts as expiring in the retention dry run even when its key is on the DNC list', async () => {
      const before = await sup('GET', '/api/admin/outreach/retention')
      assert.equal(before.status, 200, JSON.stringify(before.json))
      const d = await sup('POST', '/api/admin/outreach/dnc', { key_type: 'domain', value: dncDomain, reason: 'other' })
      assert.equal(d.status, 201, JSON.stringify(d.json))
      dncId = d.json.entry.id
      const { error } = await db.from('outreach_key_hashes').insert({
        key_type: 'domain', key_hash: plantedHash, lead_type: 'brand', expires_at: new Date(Date.now() - 86_400_000).toISOString(),
      })
      assert.equal(error, null, error?.message)
      const after = await sup('GET', '/api/admin/outreach/retention')
      assert.equal(after.json.retention.key_hashes_expired, before.json.retention.key_hashes_expired + 1)
    })
  } finally {
    await db.from('outreach_key_hashes').delete().eq('key_hash', plantedHash)
    if (dncId) {await sup('DELETE', `/api/admin/outreach/dnc/${dncId}`, { reason: 'outreach-check cleanup' })}
    // Creators have no purge route: soft-deleted, so retention removes them
    // after 30 days. Brands are purged now (re-import purge, no hashes).
    if (creators.length > 0) {await sup('POST', '/api/admin/outreach/leads/creators/delete', { lead_ids: creators })}
    if (brands.length > 0) {
      await sup('POST', '/api/admin/outreach/leads/brands/delete', { lead_ids: brands })
      await sup('POST', '/api/admin/outreach/leads/brands/purge', { lead_ids: brands, commit: true })
    }
    console.log(`\nCleanup: ${creators.length} test creators soft-deleted, ${brands.length} test brands purged, DNC entry and planted hash removed.`)
  }
}


// Import batches (outreach_import_batches_migration.sql). A 1,174-row Apollo
// file hit the statement timeout as one call; imports now go in
// IMPORT_BATCH_SIZE batches. Pure: header shape of that file, chunking,
// runInBatches (progress, stop on the first failed batch, the rest listed),
// mergeApolloReports.
async function importBatchChecks() {
  console.log('\nImport batch checks (pure)\n')
  const H = ['Comapny Name', 'Website', 'Employes size', 'First Name', 'Last Name', 'Tittle', 'Email', 'Linkedin']

  await check('Apollo YC file shape: "Comapny Name", "Employes size", "Tittle" map without any manual change', () => {
    assert.deepEqual(rules.apolloMapping(H), {
      'Comapny Name': 'company', Website: 'website', 'Employes size': 'team_size', 'First Name': 'first_name',
      'Last Name': 'last_name', Tittle: 'title', Email: 'email', Linkedin: 'linkedin',
    })
    assert.equal(rules.isApolloHeaders(H), true)
    const csv = `${H.join(',')}\nAcme,acme.io,11-50,Ann,Lee,CEO,ann@acme.io,linkedin.com/in/ann\n"Beta, Inc",https://beta.dev,1-10,Bo,,CTO,bo@beta.dev,\nAcme,acme.io,11-50,Cy,Ray,COO,cy@acme.io,`
    const parsed = rules.parseCsv(csv)
    const m = rules.apolloMapping(parsed[0])
    const rows = parsed.slice(1).map((cells, i) => rules.mapApolloRow(parsed[0], cells, m, i + 2))
    assert.deepEqual(rows.map((r) => r.errors), [[], [], []])
    assert.deepEqual(rows.map((r) => [r.row.company, r.row.domain, r.row.title]), [['Acme', 'acme.io', 'CEO'], ['Beta, Inc', 'beta.dev', 'CTO'], ['Acme', 'acme.io', 'COO']])
  })

  await check('import batches: 200 rows per batch; 1,174 rows → 5 × 200 + 174', () => {
    assert.equal(rules.IMPORT_BATCH_SIZE, 200)
    const sizes = rules.chunkRows(Array.from({ length: 1174 }, (_, i) => i)).map((b) => b.length)
    assert.deepEqual(sizes, [200, 200, 200, 200, 200, 174])
    assert.deepEqual(rules.chunkRows([], 200), [])
    assert.deepEqual(rules.chunkRows([1, 2, 3], 0), [[1], [2], [3]], 'size below 1 counts as 1')
  })

  await check('runInBatches: progress "400 of 1,174"; the first failed batch stops the run and lists its rows and the rest', async () => {
    const rows = Array.from({ length: 1174 }, (_, i) => ({ _row: i + 2 }))
    const progress = []
    const sent = []
    const ok = await rules.runInBatches(rows, async (b, i) => { sent.push(i); return { ok: true, value: b.length } }, (u, t) => progress.push(`${u}/${t}`))
    assert.deepEqual(progress, ['200/1174', '400/1174', '600/1174', '800/1174', '1000/1174', '1174/1174'])
    assert.equal(ok.done, 1174)
    assert.equal(ok.failed, null)
    assert.deepEqual(ok.results, [200, 200, 200, 200, 200, 174])

    sent.length = 0
    const bad = await rules.runInBatches(rows, async (b, i) => { sent.push(i); return i === 2 ? { ok: false, reason: 'timeout' } : { ok: true, value: b.length } })
    assert.deepEqual(sent, [0, 1, 2], 'no batch is sent after the failed one')
    assert.equal(bad.done, 400, 'the two batches before it stay')
    assert.equal(bad.failed.reason, 'timeout')
    assert.equal(bad.failed.rows.length, 774)
    assert.equal(bad.failed.rows[0]._row, 402)

    const thrown = await rules.runInBatches([1, 2, 3], async () => { throw new Error('offline') }, undefined, 2)
    assert.equal(thrown.done, 0)
    assert.equal(thrown.failed.rows.length, 3)
    assert.match(thrown.failed.reason, /connection/)
  })

  await check('mergeApolloReports: a later batch reaching a brand an earlier batch created adds to that brand; rows stay in order', () => {
    const a = { existing: [{ lead_id: 'B-1', company: 'Old', contacts: 1 }], created: [{ lead_id: 'B-9', company: 'New', contacts: 2 }], duplicates: [{ row: 5, email: 'x@y.z' }], dnc: [], errors: [{ row: 9, reason: 'e' }] }
    const b = { existing: [{ lead_id: 'B-9', company: 'New', contacts: 1 }, { lead_id: 'B-1', company: 'Old', contacts: 2 }], created: [{ lead_id: 'B-10', company: 'Newer', contacts: 1 }], duplicates: [{ row: 3, email: 'q@y.z' }], dnc: [{ row: 4, key: 'domain:d.io' }], errors: [] }
    const m = rules.mergeApolloReports(a, b)
    assert.deepEqual(m.created, [{ lead_id: 'B-9', company: 'New', contacts: 3 }, { lead_id: 'B-10', company: 'Newer', contacts: 1 }])
    assert.deepEqual(m.existing, [{ lead_id: 'B-1', company: 'Old', contacts: 3 }])
    assert.deepEqual(m.duplicates.map((d) => d.row), [3, 5])
    assert.equal(m.dnc.length, 1)
    assert.deepEqual(rules.mergeApolloReports(rules.emptyApolloReport(), rules.emptyApolloReport()), rules.emptyApolloReport())
  })

  await check('groupApolloBatches: rows sharing an email, domain, website or company (even through other rows) share a batch, in file order', () => {
    const r = (i, company, website, email) => ({ _row: i, company, website, domain: rules.normalizeDomain(website), email })
    const rows = [
      r(2, 'Acme', 'https://acme.io', 'a@acme.io'),
      ...Array.from({ length: 250 }, (_, i) => r(i + 3, `Solo ${i}`, `https://solo${i}.io`, `p@solo${i}.io`)),
      r(253, 'ACME ', 'https://other.io', 'b@other.io'), // same company as row 2, other domain
      r(254, 'Third', 'https://third.io', 'b@other.io'), // same email as row 253 → joins Acme's group too
      r(255, 'Solo 0', 'https://late.io', 'z@late.io'), // same company as row 3
    ]
    const batches = rules.groupApolloBatches(rows, 200)
    const where = new Map(batches.flatMap((b, i) => b.map((x) => [x._row, i])))
    assert.equal(where.get(2), where.get(253))
    assert.equal(where.get(253), where.get(254), 'joined through a shared email')
    assert.equal(where.get(3), where.get(255))
    assert.ok(batches.every((b) => b.length <= 200))
    assert.deepEqual(batches.flat().map((x) => x._row).sort((a, b) => a - b), rows.map((x) => x._row), 'every row exactly once')
    for (const b of batches) {assert.deepEqual(b.map((x) => x._row), [...b.map((x) => x._row)].sort((p, q) => p - q), 'file order inside a batch')}
    // One company with 300 contacts stays whole: a batch of its own.
    const big = rules.groupApolloBatches([...Array.from({ length: 300 }, (_, i) => r(i + 2, 'Big', 'https://big.io', `p${i}@big.io`)), r(302, 'Small', 'https://small.io', 's@small.io')], 200)
    assert.deepEqual(big.map((b) => b.length), [300, 1])
    // 1,174 unrelated rows → 200-row batches
    const many = Array.from({ length: 1174 }, (_, i) => r(i + 2, `C${i}`, `https://c${i}.io`, `x@c${i}.io`))
    assert.deepEqual(rules.groupApolloBatches(many).map((b) => b.length), [200, 200, 200, 200, 200, 174])
  })

  await check('grouped batches give the same preview as one whole-file call (simulated repeat / new-brand rules)', () => {
    // The repeat and new-brand rules of outreach_import_contacts(), no database:
    // an email seen earlier is a repeat; a row whose domain, website or
    // company matches a brand created earlier joins it, else creates one.
    const simulate = (rows) => {
      const seen = new Map(); const brands = new Map(); const created = []; const dups = []
      for (const row of rows) {
        const keys = rules.apolloRowKeys(row)
        const email = keys.find((k) => k.startsWith('e:'))
        if (email && seen.has(email)) {dups.push([row._row, seen.get(email)]); continue}
        const brandKeys = keys.filter((k) => !k.startsWith('e:'))
        let b = ['d:', 'w:', 'c:'].map((p) => brandKeys.find((k) => k.startsWith(p))).map((k) => k && brands.get(k)).find(Boolean)
        if (!b) {b = { first: row._row, contacts: 0 }; created.push(b); for (const k of brandKeys) {brands.set(k, b)}}
        b.contacts += 1
        if (email) {seen.set(email, row._row)}
      }
      return { created: created.map((b) => `${b.first}:${b.contacts}`).sort(), dups: dups.map((d) => d.join('<')).sort() }
    }
    // 1,174 rows, ~2 contacts per company, repeats far apart, companies
    // reappearing with another domain, emails reused across companies.
    let seed = 7
    const rand = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n }
    const rows = []
    for (let i = 0; i < 1174; i++) {
      const co = rand(600)
      const site = rand(10) === 0 ? `https://alt${rand(50)}.io` : `https://co${co}.io`
      // One row in twelve repeats an earlier row's email, often far back.
      const email = i > 0 && rand(12) === 0 ? rows[rand(i)].email : `p${i}@co${co}.io`
      rows.push({ _row: i + 2, company: `Co ${co}`, website: site, domain: rules.normalizeDomain(site), email })
    }
    const whole = simulate(rows)
    const parts = rules.groupApolloBatches(rows, 200).map(simulate)
    assert.ok(whole.dups.length > 10, 'the file has repeats to judge')
    assert.deepEqual({ created: parts.flatMap((p) => p.created).sort(), dups: parts.flatMap((p) => p.dups).sort() }, whole)
  })

  await check('tagPreviewBrands: preview ids "new-N" from different batches stay apart after merging', () => {
    const part = { existing: [], created: [{ lead_id: 'new-1', company: 'A', contacts: 1 }], duplicates: [], dnc: [], errors: [] }
    const merged = rules.mergeApolloReports(rules.tagPreviewBrands(part, 0), rules.tagPreviewBrands({ ...part, created: [{ lead_id: 'new-1', company: 'B', contacts: 2 }] }, 1))
    assert.deepEqual(merged.created, [{ lead_id: 'new-1-1', company: 'A', contacts: 1 }, { lead_id: 'new-2-1', company: 'B', contacts: 2 }])
    assert.equal(rules.tagPreviewBrands({ ...part, created: [{ lead_id: 'B-0001', company: 'A', contacts: 1 }] }, 3).created[0].lead_id, 'B-0001')
  })

  await check('Apollo import lists: apollo (default), yc, sponsor, manual', () => {
    assert.deepEqual([...rules.APOLLO_IMPORT_LISTS], ['apollo', 'yc', 'sponsor', 'manual'])
  })
}

// 1,000+ synthetic rows (fake .example emails) through the same routes and
// batches the import page uses, with per-batch timings. Apollo file (YC
// header shape, list yc, two contacts per company, a repeated email in a
// later batch, a do-not-contact domain, a fingerprinted email) and a
// 1,000-row brand file through /import/commit. Needs SUPER_ADMIN_TOKEN; the
// fingerprint row needs the service-role key in .env.local. WRITES DATA:
// test brands (purged after), one DNC domain and one planted hash (removed).
async function importBatchesHttpChecks() {
  const fileEnv = { ...loadEnvFile(path.join(REPO_ROOT, '.env.local')), ...loadEnvFile(path.join(REPO_ROOT, '.env.test.local')) }
  const getEnv = (k) => process.env[k] ?? fileEnv[k] ?? ''
  const BASE_URL = getEnv('BASE_URL') || 'http://localhost:3000'
  console.log(`\nImport batch HTTP checks against ${BASE_URL} (writes data)\n`)
  const SUPER = getEnv('SUPER_ADMIN_TOKEN')
  if (!SUPER) {
    skip('import batch checks', 'SUPER_ADMIN_TOKEN not set in .env.test.local')
    return
  }
  const sup = async (method, urlPath, body) => {
    const res = await fetch(`${BASE_URL}${urlPath}`, {
      method, headers: { Cookie: `auth_token=${SUPER}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    })
    let json = null
    try { json = await res.json() } catch { /* empty */ }
    return { status: res.status, json }
  }
  const ping = await sup('GET', '/api/admin/outreach/dashboard').catch(() => null)
  if (!ping) {
    skip('import batch checks', `no server at ${BASE_URL}; start the dev server first`)
    return
  }
  if (ping.status === 401 || ping.status === 403) {
    skip('import batch checks', `SUPER_ADMIN_TOKEN was refused (${ping.status}); put a fresh super admin auth_token cookie in .env.test.local`)
    return
  }
  const url = getEnv('NEXT_PUBLIC_SUPABASE_URL')
  const key = getEnv('SUPABASE_SERVICE_ROLE_KEY')
  let db = null
  let version = 0
  if (url && key) {
    const { createClient } = await import('@supabase/supabase-js')
    db = createClient(url, key, { auth: { persistSession: false } })
    version = Number((await db.rpc('outreach_schema_version')).data) || 0
  }
  const v11 = version >= 11
  if (!v11) {console.log(`  (schema ${version || 'unknown'}: list choice and fingerprint preview checks need outreach_import_batches_migration.sql)`)}
  const { createHash } = await import('node:crypto')
  const sha = (v) => createHash('sha256').update(v, 'utf8').digest('hex')

  const tag = `oib${Date.now()}`
  const apolloSource = `yc_apollo_${tag}.csv`
  const brandSource = `yc_brands_new_${tag}.csv`
  const dncDomain = `${tag}-dnc.example`
  const printEmail = `gone@${tag}-print.example`
  let dncId = null
  let planted = false
  const N = 1050
  const timings = (label, ms) => console.log(`    ${label}: ${ms.map((t) => `${t} ms`).join(', ')}`)

  try {
    // DNC domain and a fingerprinted email, so those rows are skipped per row.
    const d = await sup('POST', '/api/admin/outreach/dnc', { key_type: 'domain', value: dncDomain, reason: 'other' })
    if (d.status === 201) {dncId = d.json.entry.id}
    if (db && v11) {
      const { error } = await db.from('outreach_key_hashes').insert({ key_type: 'email', key_hash: sha(printEmail), lead_type: 'brand', expires_at: new Date(Date.now() + 86_400_000).toISOString() })
      planted = !error
    }

    // The CSV: exact YC/Apollo headers, typos included, mapped like the page.
    const H = ['Comapny Name', 'Website', 'Employes size', 'First Name', 'Last Name', 'Tittle', 'Email', 'Linkedin']
    const lines = [H.join(',')]
    for (let i = 0; i < N; i++) {
      const co = `co${Math.floor(i / 2)}`
      let email = `p${i}@${tag}-${co}.example`
      let site = `${tag}-${co}.example`
      if (i === 700) {email = `p1@${tag}-co0.example`} // same email as row 3, in a later batch
      if (i === 900) {site = dncDomain; email = `x@${dncDomain}`}
      if (i === 950 && planted) {site = `${tag}-print.example`; email = printEmail}
      lines.push([`${tag} ${co}`, site, '11-50', `F${i}`, `L${i}`, 'CEO', email, ''].join(','))
    }
    const parsed = rules.parseCsv(lines.join('\n'))
    const mapping = rules.apolloMapping(parsed[0])
    const rows = parsed.slice(1).map((cells, i) => rules.mapApolloRow(parsed[0], cells, mapping, i + 2).row)
    const body = (batch, commit) => ({ source: apolloSource, rows: batch, owner_user_id: null, owner_set: true, commit, ...(v11 ? { list: 'yc' } : {}) })

    let preview = null
    await check(`Apollo preview of ${N.toLocaleString()} rows (one call) counts the repeat, DNC and fingerprint rows`, async () => {
      const t0 = Date.now()
      preview = await sup('POST', '/api/admin/outreach/import/apollo', body(rows, false))
      console.log(`    preview: ${Date.now() - t0} ms`)
      assert.equal(preview.status, 200, JSON.stringify(preview.json))
      const r = preview.json.report
      assert.ok(r.duplicates.some((x) => x.row === 702 && x.same_as_row === 3), 'row 702 repeats row 3')
      assert.ok(r.dnc.some((x) => x.row === 902), 'row 902 is on the do-not-contact list')
      if (planted) {assert.ok(r.duplicates.some((x) => x.row === 952 && x.fingerprint), 'row 952 is fingerprinted')}
      assert.equal(r.errors.length, 0, JSON.stringify(r.errors.slice(0, 3)))
    })

    await check('Apollo preview in grouped batches (as the page sends it) gives the same counts as one request', async () => {
      const ms = []
      const run = await rules.runBatches(rules.groupApolloBatches(rows), async (batch) => {
        const t0 = Date.now()
        const r = await sup('POST', '/api/admin/outreach/import/apollo', body(batch, false))
        ms.push(Date.now() - t0)
        return r.status === 200 ? { ok: true, value: r.json.report } : { ok: false, reason: `${r.status} ${r.json?.error}` }
      })
      timings('Apollo preview batches', ms)
      assert.ok(!run.failed, `stopped after ${run.done} rows: ${run.failed?.reason}`)
      const merged = run.results.reduce((acc, x, i) => rules.mergeApolloReports(acc, rules.tagPreviewBrands(x, i)), rules.emptyApolloReport())
      const sum = (rep) => ({
        contacts: [...rep.existing, ...rep.created].reduce((n, b) => n + Number(b.contacts), 0),
        created: rep.created.length, existing: rep.existing.length,
        duplicates: rep.duplicates.map((d) => `${d.row}:${d.same_as_row ?? ''}:${d.fingerprint ? 'f' : ''}`).sort(),
        dnc: rep.dnc.map((d) => d.row).sort(), errors: rep.errors.length,
      })
      assert.deepEqual(sum(merged), sum(preview.json.report))
    })

    await check(`Apollo commit of ${N.toLocaleString()} rows in 200-row batches: every batch answers 200, per-row skips never fail a batch`, async () => {
      const ms = []
      const run = await rules.runInBatches(rows, async (batch) => {
        const t0 = Date.now()
        const r = await sup('POST', '/api/admin/outreach/import/apollo', body(batch, true))
        ms.push(Date.now() - t0)
        return r.status === 200 ? { ok: true, value: r.json } : { ok: false, reason: `${r.status} ${r.json?.error}` }
      })
      timings('Apollo batches', ms)
      assert.ok(!run.failed, `stopped after ${run.done} rows: ${run.failed?.reason}`)
      const merged = run.results.reduce((acc, x) => rules.mergeApolloReports(acc, x.report), rules.emptyApolloReport())
      const added = [...merged.existing, ...merged.created].reduce((n, b) => n + Number(b.contacts), 0)
      const skippedRows = 1 + (dncId ? 1 : 0) + (planted ? 1 : 0)
      assert.equal(added, N - skippedRows, `contacts added (skips: ${JSON.stringify({ dup: merged.duplicates.length, dnc: merged.dnc.length, err: merged.errors })})`)
      assert.ok(merged.duplicates.some((x) => x.row === 702), 'the repeat in a later batch is a duplicate of the saved contact')
      if (dncId) {assert.ok(merged.dnc.some((x) => x.row === 902))}
      if (planted) {assert.ok(merged.duplicates.some((x) => x.row === 952 && x.fingerprint))}
      assert.equal(run.results.reduce((n, x) => n + (x.not_imported?.length ?? 0), 0), 0)
    })

    if (v11) {
      await check('Apollo import: new brands go on the chosen list (yc); a bad list is refused', async () => {
        const { data } = await db.from('outreach_brands').select('list').eq('source', apolloSource).limit(2000)
        assert.ok((data ?? []).length > 500, `brands created: ${(data ?? []).length}`)
        assert.ok(data.every((b) => b.list === 'yc'), JSON.stringify([...new Set(data.map((b) => b.list))]))
        const bad = await sup('POST', '/api/admin/outreach/import/apollo', { ...body(rows.slice(0, 1), false), list: 'nope' })
        assert.equal(bad.status, 400)
      })
    }

    await check('brand file of 1,000 rows through /import/commit in 200-row batches', async () => {
      const leads = Array.from({ length: 1000 }, (_, i) => ({ _row: i + 2, company: `${tag} file ${i}`, domain: `${tag}-file-${i}.example`, website: `https://${tag}-file-${i}.example`, owner_user_id: null, owner_set: true }))
      const ms = []
      const run = await rules.runInBatches(leads, async (batch) => {
        const t0 = Date.now()
        const r = await sup('POST', '/api/admin/outreach/import/commit', { lead_type: 'brand', source: brandSource, rows: batch })
        ms.push(Date.now() - t0)
        return r.status === 200 ? { ok: true, value: r.json } : { ok: false, reason: `${r.status} ${r.json?.error}` }
      })
      timings('brand file batches', ms)
      assert.ok(!run.failed, `stopped after ${run.done} rows: ${run.failed?.reason}`)
      assert.equal(run.results.reduce((n, x) => n + x.inserted, 0), 1000)
      assert.ok(run.results.every((x) => x.stopped === false))
    })
  } finally {
    if (planted) {await db.from('outreach_key_hashes').delete().eq('key_hash', sha(printEmail))}
    if (dncId) {await sup('DELETE', `/api/admin/outreach/dnc/${dncId}`, { reason: 'outreach-check cleanup' })}
    // Purge every test brand (re-import purge, no fingerprints), 200 ids per request.
    let purged = 0
    for (const source of [apolloSource, brandSource]) {
      const ids = []
      if (db) {
        const { data } = await db.from('outreach_brands').select('lead_id').eq('source', source).limit(5000)
        ids.push(...(data ?? []).map((b) => b.lead_id))
      } else {
        const r = await sup('GET', `/api/admin/outreach/leads/brands?q=${encodeURIComponent(tag)}&limit=200&ids=1`)
        ids.push(...(r.json?.ids ?? []))
      }
      // With the service key the purge goes straight to the database, so a
      // dev server that stopped answering still leaves no test brands.
      for (const chunk of rules.chunkRows(ids, 200)) {
        if (db) {
          await db.rpc('outreach_delete_leads', { p_lead_type: 'brand', p_lead_ids: chunk, p_user_id: null })
          const p = await db.rpc('outreach_purge_deleted_brands', { p_lead_ids: chunk, p_dry_run: false })
          purged += p.data?.brands ?? 0
        } else {
          await sup('POST', '/api/admin/outreach/leads/brands/delete', { lead_ids: chunk }).catch(() => null)
          const p = await sup('POST', '/api/admin/outreach/leads/brands/purge', { lead_ids: chunk, commit: true }).catch(() => null)
          purged += p?.json?.purge?.brands ?? 0
        }
      }
    }
    console.log(`\nCleanup: ${purged} test brands purged${dncId ? ', DNC domain removed' : ''}${planted ? ', planted hash removed' : ''}.`)
  }
}


// Partners (outreach_partners_migration.sql). Pure: website key (domain vs
// shared link hosts), duplicate / DNC keys, field validation, the "Managed
// by" note, retention exemptions.
async function partnerChecks() {
  console.log('\nPartner checks (pure)\n')
  const constants = await import(tsUrl('src/utils/constants.ts'))
  const lists = { countries: constants.COUNTRIES.map((c) => c.name), platforms: constants.PLATFORMS.map((p) => p.id), niches: constants.NICHES }

  await check('partner website key: the host for a company site, the full URL on shared link / social hosts', () => {
    assert.deepEqual(rules.partnerSiteKey('https://www.TalentHouse.in/about/'), { type: 'domain', value: 'talenthouse.in' })
    assert.deepEqual(rules.partnerSiteKey('linktr.ee/NeerajManager'), { type: 'profile_url', value: 'linktr.ee/neerajmanager' })
    assert.deepEqual(rules.partnerSiteKey('https://agent.substack.com/p/x'), { type: 'profile_url', value: 'agent.substack.com/p/x' })
    assert.equal(rules.partnerSiteKey(''), null)
    assert.notDeepEqual(rules.partnerSiteKey('linktr.ee/a'), rules.partnerSiteKey('linktr.ee/b'), 'two people on linktr.ee never clash')
  })

  await check('partner keys: email, LinkedIn (profile_url), website; DNC keys add the email domain', () => {
    const p = { email: 'Raj@TalentHouse.in', linkedin: 'https://www.linkedin.com/in/raj/', website: 'talenthouse.in' }
    assert.deepEqual(rules.partnerKeys(p), [
      { type: 'email', value: 'raj@talenthouse.in' },
      { type: 'profile_url', value: 'linkedin.com/in/raj' },
      { type: 'domain', value: 'talenthouse.in' },
    ])
    assert.ok(rules.partnerDncKeys(p).some((k) => k.type === 'domain' && k.value === 'talenthouse.in'))
    assert.deepEqual(rules.partnerKeys({}), [])
  })

  await check('validatePartnerFields: name required on add, lists only from COUNTRIES / PLATFORMS / NICHES, URLs and emails cleaned', () => {
    const ok = rules.validatePartnerFields({
      name: 'Raj Mehta', type: 'talent_manager', email: 'RAJ@talenthouse.in', website: 'talenthouse.in',
      countries: ['India', 'India'], platforms: ['youtube'], niches: ['AI & Machine Learning'], introduced_by: 'C-0042', follow_up_date: '2026-12-01',
    }, lists, false)
    assert.deepEqual(ok.errors, {})
    assert.equal(ok.values.email, 'raj@talenthouse.in')
    assert.equal(ok.values.website, 'https://talenthouse.in')
    assert.deepEqual(ok.values.countries, ['India'])
    assert.ok(rules.validatePartnerFields({}, lists, false).errors.name)
    assert.deepEqual(rules.validatePartnerFields({ notes: 'x' }, lists, true).errors, {}, 'an edit needs no name')
    const bad = rules.validatePartnerFields({ name: 'X', type: 'boss', countries: ['Mars'], platforms: ['myspace'], email: 'nope', introduced_by: 'B-1', follow_up_date: 'soon', owner: 'x' }, lists, false)
    assert.deepEqual(Object.keys(bad.errors).sort(), ['countries', 'email', 'follow_up_date', 'introduced_by', 'owner', 'platforms', 'type'])
    assert.ok(rules.validatePartnerFields({ name: 'x'.repeat(256) }, lists, false).errors.name)
  })

  await check('"Managed by" note: only for a partner the viewer does not own, naming its owner', () => {
    assert.equal(rules.managedByNote([]), null)
    assert.equal(rules.managedByNote([{ owned_by_me: true, owner_name: 'Ali' }]), null)
    assert.equal(rules.managedByNote([{ owned_by_me: false, owner_name: 'Faizan' }]), 'This creator has a manager. Check with Faizan before contacting.')
    assert.match(rules.managedByNote([{ owned_by_me: false, owner_name: null }]), /Check with an admin/)
  })

  await check('partner statuses and retention: Active partner and Paused are kept past 24 months', () => {
    assert.deepEqual([...rules.PARTNER_STATUSES], ['new', 'in_contact', 'active', 'paused', 'not_a_fit'])
    assert.deepEqual([...rules.PARTNER_RETENTION_EXEMPT], ['active', 'paused'])
    assert.deepEqual([...rules.PARTNER_TYPES], ['agency', 'talent_manager', 'connector'])
  })

  await check('partner shared email (schema 22): only a linked / named creator\'s email is skipped, LinkedIn and website still claimed, add + link in one call', () => {
    const read = (...p) => readFileSync(path.join(REPO_ROOT, ...p), 'utf8').replace(/\r\n/g, '\n')
    const sql = read('supabase', 'outreach_partner_shared_email_migration.sql')
    assert.match(sql, /SELECT 22 \$fn\$/, 'schema version 22')
    assert.match(sql, /v_holder\.lead_type <> 'creator' THEN RETURN false/, 'only a creator lead\'s email is shared')
    assert.match(sql, /outreach_partner_creators pc WHERE pc\.partner_id = p_partner_id/, 'a linked creator')
    assert.match(sql, /current_setting\('outreach\.partner_shared_leads', true\)/, 'or one named for this transaction')
    assert.match(sql, /IF NOT outreach_partner_email_shared\([\s\S]*?PERFORM outreach_claim_key\('email'/, 'the email claim is the only one skipped')
    assert.match(sql, /PERFORM outreach_claim_key\('profile_url', NEW\.linkedin_norm/, 'LinkedIn still claimed')
    assert.match(sql, /outreach_partner_save\(NULL, p_fields, p_user_id\)[\s\S]*outreach_partner_link\(/, 'insert then link, one function')
    assert.match(sql, /GRANT EXECUTE ON FUNCTION[\s\S]*outreach_partner_add_linked\(JSONB, VARCHAR, TEXT\[\]\)[\s\S]*TO service_role/)
    assert.doesNotMatch(sql, /TO (anon|authenticated)/)
    const post = read('src', 'app', 'api', 'admin', 'outreach', 'partners', 'route.ts')
    assert.match(post, /leadAccess\(supabase, caller, 'creator', intro\)/, 'a member shares only with a creator they reach')
    assert.match(post, /outreach_partner_add_linked/)
    const apply = read('src', 'lib', 'outreach', 'approvals-apply.ts')
    assert.match(apply, /partnerKeyCheck\(supabase, values, null, sharedOk \? leadIds : \[\]\)/, 'Approvals: the item\'s creators')
    assert.match(apply, /outreach_partner_add_linked/)
  })
}

// Partners over HTTP. Needs SUPER_ADMIN_TOKEN; OUTREACH_TOKEN and
// TEST_OUTREACH_TOKEN_2 (two members) add the access checks; ADMIN_TOKEN adds
// "plain admins don't delete". WRITES DATA: test partners and creator leads,
// one DNC domain. Partners are removed for good with the service key when
// .env.local has it (else soft-deleted), creators soft-deleted.
async function partnersHttpChecks() {
  const fileEnv = { ...loadEnvFile(path.join(REPO_ROOT, '.env.local')), ...loadEnvFile(path.join(REPO_ROOT, '.env.test.local')) }
  const getEnv = (k) => process.env[k] ?? fileEnv[k] ?? ''
  const BASE_URL = getEnv('BASE_URL') || 'http://localhost:3000'
  console.log(`\nPartner HTTP checks against ${BASE_URL} (writes data)\n`)
  const tokens = { super: getEnv('SUPER_ADMIN_TOKEN'), admin: getEnv('ADMIN_TOKEN'), m1: getEnv('OUTREACH_TOKEN'), m2: getEnv('TEST_OUTREACH_TOKEN_2') }
  if (!tokens.super) {
    skip('partner checks', 'SUPER_ADMIN_TOKEN not set in .env.test.local')
    return
  }
  const as = (who) => async (method, urlPath, body) => {
    const res = await fetch(`${BASE_URL}${urlPath}`, {
      method, headers: { Cookie: `auth_token=${tokens[who]}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    })
    let json = null
    try { json = await res.json() } catch { /* empty */ }
    return { status: res.status, json }
  }
  const sup = as('super')
  const ping = await sup('GET', '/api/admin/outreach/partners?limit=1').catch(() => null)
  if (!ping) {skip('partner checks', `no server at ${BASE_URL}; start the dev server first`); return}
  if (ping.status === 409) {skip('partner checks', 'run supabase/outreach_partners_migration.sql first'); return}
  if (ping.status !== 200) {skip('partner checks', `SUPER_ADMIN_TOKEN was refused (${ping.status}); put a fresh one in .env.test.local`); return}

  // Members (optional): their user ids and display names from /team.
  const ids = {}
  const names = {}
  for (const who of ['m1', 'm2', 'admin']) {
    if (!tokens[who]) {continue}
    const r = await as(who)('GET', '/api/admin/outreach/team')
    if (r.status !== 200) {tokens[who] = ''; continue}
    ids[who] = r.json.me.user_id
    names[who] = r.json.team.find((t) => t.user_id === ids[who])?.display_name ?? null
    if (who !== 'admin' && (r.json.me.role !== 'outreach' || !r.json.team.some((t) => t.user_id === ids[who] && t.is_active))) {tokens[who] = ''}
  }
  const members = !!(tokens.m1 && tokens.m2 && ids.m1 !== ids.m2)
  if (!members) {console.log('  (member access checks skipped: OUTREACH_TOKEN and TEST_OUTREACH_TOKEN_2 must be two active outreach members with fresh tokens)')}

  const url = getEnv('NEXT_PUBLIC_SUPABASE_URL')
  const key = getEnv('SUPABASE_SERVICE_ROLE_KEY')
  let db = null
  if (url && key) {
    const { createClient } = await import('@supabase/supabase-js')
    db = createClient(url, key, { auth: { persistSession: false } })
  }

  const tag = `opt${Date.now()}`
  const partners = []
  const creators = []
  let dncId = null
  const api = '/api/admin/outreach/partners'
  const addPartner = async (who, body) => {
    const r = await as(who)('POST', api, { name: `${tag} ${body.name ?? 'partner'}`, source: 'outreach-check', ...body })
    if (r.status === 201) {partners.push(r.json.partner.partner_id)}
    return r
  }
  const addCreator = async (body) => {
    const r = await sup('POST', '/api/admin/outreach/leads/creators', { source: 'outreach-check', ...body })
    if (r.status === 201) {creators.push(r.json.lead.lead_id)}
    return r
  }

  try {
    let p1 = null
    await check('partners: add one (P- id, owner set, keys claimed); members can\'t pick another owner', async () => {
      const r = await addPartner('super', {
        name: 'Raj', type: 'talent_manager', company: `${tag} Talent`, email: `raj@${tag}-talent.example`,
        linkedin: `linkedin.com/in/${tag}-raj`, website: `${tag}-talent.example`, countries: ['India'], platforms: ['youtube'],
        niches: ['AI & Machine Learning'], owner_user_id: members ? ids.m1 : undefined,
      })
      assert.equal(r.status, 201, JSON.stringify(r.json))
      p1 = r.json.partner
      assert.match(p1.partner_id, /^P-\d+$/)
      assert.equal(p1.status, 'new')
      if (members) {
        assert.equal(p1.owner_user_id, ids.m1)
        const own = await addPartner('m1', { name: 'mine', email: `mine@${tag}-m1.example`, owner_user_id: ids.m2 })
        assert.equal(own.status, 201, JSON.stringify(own.json))
        assert.equal(own.json.partner.owner_user_id, ids.m1, 'members always own what they add')
      }
    })

    await check('partners: duplicates on email, LinkedIn and website, across partners and leads, answer 409 naming the holder', async () => {
      const sameEmail = await addPartner('super', { name: 'dup', email: `RAJ@${tag}-talent.example` })
      assert.equal(sameEmail.status, 409, JSON.stringify(sameEmail.json))
      assert.equal(sameEmail.json.duplicates[0].lead_id, p1.partner_id)
      assert.equal((await addPartner('super', { name: 'dup2', linkedin: `https://www.linkedin.com/in/${tag}-raj/` })).status, 409)
      assert.equal((await addPartner('super', { name: 'dup3', website: `https://www.${tag}-talent.example/team` })).status, 409, 'same company domain')
      const creatorSameEmail = await sup('POST', '/api/admin/outreach/leads/creators', { name: 'dup', email: `raj@${tag}-talent.example`, source: 'outreach-check' })
      assert.equal(creatorSameEmail.status, 409, 'a creator lead can\'t take a partner\'s email')
      const c = await addCreator({ name: `${tag} Neeraj`, profile_url: `https://youtube.com/@${tag}neeraj`, email: `neeraj@${tag}-creator.example`, country: 'India' })
      assert.equal(c.status, 201, JSON.stringify(c.json))
      const partnerSameAsCreator = await addPartner('super', { name: 'dup4', email: `neeraj@${tag}-creator.example` })
      assert.equal(partnerSameAsCreator.status, 409)
      assert.equal(partnerSameAsCreator.json.duplicates[0].lead_id, c.json.lead.lead_id)
      const check2 = await sup('GET', `${api}/check?email=${encodeURIComponent(`raj@${tag}-talent.example`)}&exclude=${p1.partner_id}`)
      assert.equal(check2.status, 200)
      assert.equal(check2.json.duplicates.length, 0, 'a partner never clashes with itself')
    })

    // Schema 22: a manager writing from the creator's own address.
    const sharedVersion = db ? Number((await db.rpc('outreach_schema_version')).data) || 0 : 0
    if (sharedVersion < 22) {
      skip('partners: same email as the introduced creator', db ? 'run supabase/outreach_partner_shared_email_migration.sql first' : 'SUPABASE_SERVICE_ROLE_KEY not set (reads the schema version)')
    } else {
      await check('partners: same email as the "Introduced by" creator → added, linked, creator keeps the key; edits keep it; others still 409', async () => {
        const c = await addCreator({ name: `${tag} Sharbel`, profile_url: `https://youtube.com/@${tag}sharbel`, email: `team@${tag}-sharbel.example` })
        assert.equal(c.status, 201, JSON.stringify(c.json))
        const leadId = c.json.lead.lead_id
        const email = `team@${tag}-sharbel.example`
        const live = await sup('GET', `${api}/check?email=${encodeURIComponent(email)}&introduced_by=${leadId}`)
        assert.equal(live.status, 200)
        assert.equal(live.json.duplicates.length, 0, 'the form does not block it')
        assert.equal(live.json.shared[0].lead_id, leadId)
        const noIntro = await addPartner('super', { name: 'assistant no intro', email })
        assert.equal(noIntro.status, 409, 'without the link it is still a duplicate')
        const r = await addPartner('super', { name: 'assistant', type: 'talent_manager', email: email.toUpperCase(), introduced_by: leadId })
        assert.equal(r.status, 201, JSON.stringify(r.json))
        const pid = r.json.partner.partner_id
        assert.deepEqual(r.json.linked, [leadId])
        assert.equal(r.json.partner.email_norm, email)
        const mgr = await sup('GET', `/api/admin/outreach/leads/creators/${leadId}/managers`)
        assert.equal(mgr.status, 200)
        assert.ok(mgr.json.managers.some((m) => m.partner_id === pid), 'creator shows "Managed by" the partner')
        if (db) {
          const { data: key } = await db.from('outreach_keys').select('lead_type, lead_id').eq('key_type', 'email').eq('key_value', email).single()
          assert.deepEqual(key, { lead_type: 'creator', lead_id: leadId }, 'the creator keeps the email key')
        }
        const edit = await sup('PATCH', `${api}/${pid}`, { notes: 'edit keeps the shared email' })
        assert.equal(edit.status, 200, JSON.stringify(edit.json))
        const third = await addPartner('super', { name: 'third', email, introduced_by: creators[0] })
        assert.equal(third.status, 409, 'another creator as introducer does not unlock it')
        const lead2 = await sup('POST', '/api/admin/outreach/leads/creators', { name: `${tag} dup`, email, source: 'outreach-check' })
        assert.equal(lead2.status, 409, 'a new lead still cannot take the email')
      })
    }

    await check('partners: two people on linktr.ee don\'t clash; the same linktr.ee page does', async () => {
      const a = await addPartner('super', { name: 'lt a', website: `linktr.ee/${tag}a` })
      const b = await addPartner('super', { name: 'lt b', website: `linktr.ee/${tag}b` })
      assert.equal(a.status, 201, JSON.stringify(a.json))
      assert.equal(b.status, 201, JSON.stringify(b.json))
      assert.equal((await addPartner('super', { name: 'lt a2', website: `https://linktr.ee/${tag}A/` })).status, 409)
    })

    await check('partners: the do-not-contact list blocks an add', async () => {
      const d = await sup('POST', '/api/admin/outreach/dnc', { key_type: 'domain', value: `${tag}-dnc.example`, reason: 'other' })
      assert.equal(d.status, 201, JSON.stringify(d.json))
      dncId = d.json.entry.id
      const r = await addPartner('super', { name: 'dnc', email: `x@${tag}-dnc.example` })
      assert.equal(r.status, 409, JSON.stringify(r.json))
      assert.match(r.json.error, /do-not-contact/)
    })

    await check('creator link: set from the partner, shown as "Managed by" on the creator, removed again', async () => {
      const lead = creators[0]
      const link = await sup('POST', `${api}/${p1.partner_id}/creators`, { lead_id: lead, link: true })
      assert.equal(link.status, 200, JSON.stringify(link.json))
      assert.equal(link.json.changed, true)
      assert.equal((await sup('POST', `${api}/${p1.partner_id}/creators`, { lead_id: lead, link: true })).json.changed, false, 'linking twice changes nothing')
      const m = await sup('GET', `/api/admin/outreach/leads/creators/${lead}/managers`)
      assert.equal(m.status, 200, JSON.stringify(m.json))
      assert.deepEqual(m.json.managers.map((x) => x.partner_id), [p1.partner_id])
      assert.equal(m.json.note, null, 'admins see the partner, no note')
      const detail = await sup('GET', `${api}/${p1.partner_id}`)
      assert.deepEqual(detail.json.creators.map((c) => c.lead_id), [lead])
      assert.equal(detail.json.partner.linked_creators, 1)
      const who = await sup('GET', `${api}?who=1&country=India&limit=200`)
      assert.equal(who.status, 200)
      const row = who.json.partners.find((x) => x.partner_id === p1.partner_id)
      assert.ok(row, 'covers India')
      assert.equal(row.linked_in_country, 1)
      const unlink = await sup('POST', `${api}/${p1.partner_id}/creators`, { lead_id: lead, link: false })
      assert.equal(unlink.json.changed, true)
      assert.equal((await sup('GET', `/api/admin/outreach/leads/creators/${lead}/managers`)).json.managers.length, 0)
      await sup('POST', `${api}/${p1.partner_id}/creators`, { lead_id: lead, link: true })
    })

    if (members) {
      await check('member access: own partners only (404 otherwise), no owner change, no delete', async () => {
        const m1 = as('m1')
        const m2 = as('m2')
        assert.equal((await m1('GET', `${api}/${p1.partner_id}`)).status, 200)
        assert.equal((await m2('GET', `${api}/${p1.partner_id}`)).status, 404)
        assert.equal((await m2('PATCH', `${api}/${p1.partner_id}`, { notes: 'x' })).status, 404)
        assert.equal((await m2('POST', `${api}/${p1.partner_id}/actions`, { action: 'contacted' })).status, 404)
        assert.ok(!(await m2('GET', `${api}?limit=200`)).json.partners.some((p) => p.partner_id === p1.partner_id), 'not in another member\'s list')
        assert.ok(!(await m2('GET', `${api}?owner=${ids.m1}&limit=200`)).json.partners.some((p) => p.partner_id === p1.partner_id), 'owner filter ignored for members')
        assert.ok((await m1('GET', `${api}?limit=200`)).json.partners.some((p) => p.partner_id === p1.partner_id))
        assert.equal((await m1('PATCH', `${api}/${p1.partner_id}`, { owner_user_id: ids.m2 })).status, 403)
        assert.equal((await m1('PATCH', `${api}/${p1.partner_id}`, { notes: `${tag} note` })).status, 200)
        assert.equal((await m1('DELETE', `${api}/${p1.partner_id}`)).status, 403)
        if (tokens.admin) {assert.equal((await as('admin')('DELETE', `${api}/${p1.partner_id}`)).status, 403, 'plain admins don\'t delete')}
      })

      await check('"Managed by" for a member: the other member\'s partner shows by name, with "check with <owner>"', async () => {
        const c2 = await addCreator({ name: `${tag} Other`, profile_url: `https://youtube.com/@${tag}other`, owner_user_id: ids.m2 })
        assert.equal(c2.status, 201, JSON.stringify(c2.json))
        const leadId = c2.json.lead.lead_id
        assert.equal((await sup('POST', `${api}/${p1.partner_id}/creators`, { lead_id: leadId, link: true })).status, 200)
        const m = await as('m2')('GET', `/api/admin/outreach/leads/creators/${leadId}/managers`)
        assert.equal(m.status, 200, JSON.stringify(m.json))
        assert.equal(m.json.managers[0].owned_by_me, false)
        assert.equal(m.json.note, `This creator has a manager. Check with ${names.m1 ?? 'an admin'} before contacting.`)
        // m2 can't link their creator to a partner they don't own, nor m1 to m2's creator.
        assert.equal((await as('m2')('POST', `${api}/${p1.partner_id}/creators`, { lead_id: leadId, link: false })).status, 404)
        assert.equal((await as('m1')('POST', `${api}/${p1.partner_id}/creators`, { lead_id: leadId, link: false })).status, 404)
        // The partner's creator list shows m2's creator to m1 by name only.
        const detail = await as('m1')('GET', `${api}/${p1.partner_id}`)
        const row = detail.json.creators.find((c) => c.lead_id === leadId)
        assert.equal(row.visible, false)
        assert.equal(row.profile_url, null)
      })
    }

    await check('actions: log contact (New → In contact, follow-up on Today), undo puts it back, only once', async () => {
      const owner = members ? as('m1') : sup
      const today = rules.karachiToday()
      const r = await owner('POST', `${api}/${p1.partner_id}/actions`, { action: 'contacted', channel: 'email', note: 'Intro call booked', follow_up_date: today })
      assert.equal(r.status, 200, JSON.stringify(r.json))
      assert.equal(r.json.partner.status, 'in_contact')
      assert.ok(r.json.partner.last_contacted_at)
      if (members) {
        const t = await as('m1')('GET', '/api/admin/outreach/today')
        assert.ok((t.json.followUps.partners ?? []).some((p) => p.partner_id === p1.partner_id), 'on the owner\'s Today page')
        assert.equal((await as('m2')('POST', '/api/admin/outreach/partners/undo', { activity_id: r.json.activity_id })).status, 403, 'only your own action')
      }
      assert.equal((await sup('POST', '/api/admin/outreach/actions/undo', { activity_id: r.json.activity_id })).status, 400, 'the lead undo refuses partner rows')
      const u = await owner('POST', '/api/admin/outreach/partners/undo', { activity_id: r.json.activity_id })
      assert.equal(u.status, 200, JSON.stringify(u.json))
      const after = await owner('GET', `${api}/${p1.partner_id}`)
      assert.equal(after.json.partner.status, 'new')
      assert.equal(after.json.partner.last_contacted_at, null)
      assert.equal((await owner('POST', '/api/admin/outreach/partners/undo', { activity_id: r.json.activity_id })).status, 409)
      const s = await owner('POST', `${api}/${p1.partner_id}/actions`, { action: 'status', status: 'active' })
      assert.equal(s.json.partner.status, 'active')
      assert.equal((await owner('POST', `${api}/${p1.partner_id}/actions`, { action: 'note' })).status, 400, 'a note needs text')
    })

    await check('delete: super admins only, soft (still blocks duplicates), restore brings it back', async () => {
      assert.equal((await sup('DELETE', `${api}/${p1.partner_id}`)).status, 200)
      if (members) {assert.equal((await as('m1')('GET', `${api}/${p1.partner_id}`)).status, 404, 'a deleted partner is gone for members')}
      assert.equal((await addPartner('super', { name: 'dup after delete', email: `raj@${tag}-talent.example` })).status, 409)
      assert.equal((await sup('PATCH', `${api}/${p1.partner_id}`, { notes: 'x' })).status, 409)
      assert.equal((await sup('POST', `${api}/${p1.partner_id}/restore`)).status, 200)
      assert.equal((await sup('GET', `${api}/${p1.partner_id}`)).json.partner.deleted_at, null)
    })
  } finally {
    if (dncId) {await sup('DELETE', `/api/admin/outreach/dnc/${dncId}`, { reason: 'outreach-check cleanup' })}
    if (partners.length > 0) {
      if (db) {
        await db.from('outreach_activity').delete().eq('lead_type', 'partner').in('lead_id', partners)
        await db.from('outreach_partners').delete().in('partner_id', partners)
      } else {
        for (const id of partners) {await sup('DELETE', `${api}/${id}`)}
      }
    }
    if (creators.length > 0) {await sup('POST', '/api/admin/outreach/leads/creators/delete', { lead_ids: creators })}
    console.log(`\nCleanup: ${partners.length} test partners ${db ? 'removed' : 'soft-deleted'}, ${creators.length} test creators soft-deleted${dncId ? ', DNC domain removed' : ''}.`)
  }
}

// Team membership never depends on, or changes, a brand / creator account.
// Needs SUPER_ADMIN_TOKEN plus TEST_TEAM_BRAND_EMAIL / TEST_TEAM_BRAND_PASSWORD:
// a DISPOSABLE brand account with a completed brand profile, role 'user',
// not on the team. It signs in (fresh tokens carry the new role) 3 times
// at /api/auth/login and once at /api/admin/auth/login: both allow 5 per
// 15 minutes per IP, so wait between runs. WRITES DATA: promotes the
// account to outreach, then removes it from the team again (role 'user',
// brand untouched, an inactive outreach_team row stays behind).
async function teamPromotionHttpChecks() {
  const fileEnv = loadEnvFile(path.join(REPO_ROOT, '.env.test.local'))
  const getEnv = (k) => process.env[k] ?? fileEnv[k] ?? ''
  const BASE_URL = getEnv('BASE_URL') || 'http://localhost:3000'
  const SUPER = getEnv('SUPER_ADMIN_TOKEN')
  const email = getEnv('TEST_TEAM_BRAND_EMAIL').trim().toLowerCase()
  const password = getEnv('TEST_TEAM_BRAND_PASSWORD')
  console.log(`\nTeam promotion HTTP checks against ${BASE_URL} (writes data)\n`)
  const missing = Object.entries({ SUPER_ADMIN_TOKEN: SUPER, TEST_TEAM_BRAND_EMAIL: email, TEST_TEAM_BRAND_PASSWORD: password }).filter(([, v]) => !v).map(([k]) => k)
  if (missing.length > 0) {
    skip('team promotion checks', `${missing.join(', ')} not set in .env.test.local`)
    return
  }

  const call = async (method, urlPath, { body, bearer, cookie, manual } = {}) => {
    const headers = { 'Content-Type': 'application/json' }
    if (bearer) {headers.Authorization = `Bearer ${bearer}`}
    if (cookie) {headers.Cookie = `auth_token=${cookie}`}
    const res = await fetch(`${BASE_URL}${urlPath}`, { method, headers, body: body ? JSON.stringify(body) : undefined, redirect: manual ? 'manual' : 'follow' })
    let json = null
    try { json = await res.clone().json() } catch { /* page or empty */ }
    return { status: res.status, json, location: res.headers.get('location') ?? '' }
  }
  const claimsOf = (token) => JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'))
  const lookup = () => call('GET', `/api/admin/outreach/team/lookup?email=${encodeURIComponent(email)}`, { cookie: SUPER })
  const userLogin = async () => {
    const r = await call('POST', '/api/auth/login', { body: { email, password } })
    if (r.status === 429) {throw new Error('login rate limited (5 per 15 minutes); wait and run again')}
    assert.equal(r.status, 200, `login: ${r.status} ${JSON.stringify(r.json)}`)
    return r.json.token
  }
  const redirectedToOutreach = (r) => r.status >= 300 && r.status < 400 && r.location.endsWith('/admin/outreach')

  const before = await lookup().catch(() => null)
  if (!before) {
    skip('team promotion checks', `no server at ${BASE_URL}; start the dev server first`)
    return
  }
  if (before.status !== 200) {
    skip('team promotion checks', `lookup returned ${before.status}; SUPER_ADMIN_TOKEN expired?`)
    return
  }
  const acct = before.json.account
  if (!acct || acct.user_type !== 'brand' || !acct.has_brand_profile || acct.role !== 'user' || acct.team_active || !acct.is_active) {
    skip('team promotion checks', `TEST_TEAM_BRAND_EMAIL must be an active brand with a profile, role user, not on the team (got ${acct ? `${acct.account_label}, role ${acct.role}${acct.team_active ? ', on the team' : ''}` : before.json.error})`)
    return
  }
  const userId = acct.user_id
  let onTeam = false
  // Tokens issued WHILE promoted: after removal the same tokens must lose
  // staff access at once (live role check), with no re-login.
  let promotedToken = null
  let promotedAdminToken = null

  try {
    await check('a brand account with a profile can be promoted; user_type and profile stay', async () => {
      assert.equal(before.json.can_add, true, before.json.error ?? '')
      assert.equal(before.json.promote, true)
      assert.match(acct.account_label, /brand account, profile complete/)
      const r = await call('POST', '/api/admin/outreach/team', { cookie: SUPER, body: { email, display_name: 'outreach-check brand', reason: 'outreach-check promotion test' } })
      assert.equal(r.status, 201, JSON.stringify(r.json))
      onTeam = true
      const after = (await lookup()).json.account
      assert.equal(after.role, 'outreach')
      assert.equal(after.user_type, 'brand', 'user_type never changes')
      assert.equal(after.has_brand_profile, true, 'brand profile untouched')
      assert.equal(after.is_active, true)
    })
    if (!onTeam) {return}

    await check('promoted: normal login works, brand area and public profile as before, outreach section open, rest of admin closed', async () => {
      const token = await userLogin()
      promotedToken = token
      const c = claimsOf(token)
      assert.equal(c.role, 'outreach')
      assert.equal(c.userType, 'brand')
      assert.ok(c.profileId, 'profileId in the token')
      const area = await call('GET', '/api/dashboard/action-needed', { bearer: token })
      assert.equal(area.status, 200, `brand API: ${area.status}`)
      assert.ok(!redirectedToOutreach(await call('GET', '/dashboard/brand', { cookie: token, manual: true })), 'brand dashboard must not redirect')
      assert.equal((await call('GET', `/api/brands/${c.profileId}`)).status, 200, 'public brand profile still there')
      const section = await call('GET', '/api/admin/outreach/team', { bearer: token })
      assert.equal(section.status, 200)
      assert.equal(section.json.me.role, 'outreach')
      assert.equal((await call('GET', '/api/admin/users?limit=1', { bearer: token })).status, 403, 'other admin APIs stay closed')
    })

    await check('promoted: an admin-login session also keeps the brand area working', async () => {
      const r = await call('POST', '/api/admin/auth/login', { body: { email, password } })
      if (r.status === 429) {throw new Error('admin login rate limited; wait and run again')}
      assert.equal(r.status, 200, JSON.stringify(r.json))
      promotedAdminToken = r.json.token
      const c = claimsOf(r.json.token)
      assert.equal(c.role, 'outreach')
      assert.ok(c.profileId, 'admin session carries the brand profile id')
      assert.equal((await call('GET', '/api/dashboard/action-needed', { cookie: r.json.token })).status, 200)
      assert.ok(!redirectedToOutreach(await call('GET', '/dashboard/brand', { cookie: r.json.token, manual: true })))
      assert.ok(redirectedToOutreach(await call('GET', '/admin/dashboard', { cookie: r.json.token, manual: true })), 'admin pages outside outreach redirect')
    })

    await check('removed: tokens issued while promoted lose staff access on the next request; a normal brand again', async () => {
      const r = await call('DELETE', `/api/admin/outreach/team/${encodeURIComponent(userId)}`, { cookie: SUPER, body: { reason: 'outreach-check promotion test cleanup' } })
      assert.equal(r.status, 200, JSON.stringify(r.json))
      onTeam = false
      assert.equal(r.json.account_deactivated, false, 'a brand with a profile is never deactivated')
      const after = (await lookup()).json.account
      assert.equal(after.role, 'user')
      assert.equal(after.user_type, 'brand')
      assert.equal(after.is_active, true)
      assert.equal(after.has_brand_profile, true)

      // The SAME tokens issued while promoted (their JWT still says
      // role=outreach): staff access is gone on the very next request,
      // the brand area still works.
      for (const [label, t, how] of [['7-day login token', promotedToken, 'bearer'], ['admin-login session', promotedAdminToken, 'cookie']]) {
        if (!t) {continue}
        assert.equal(claimsOf(t).role, 'outreach', `${label} still claims outreach`)
        const auth = how === 'bearer' ? { bearer: t } : { cookie: t }
        for (const p of ['/api/admin/outreach/team', '/api/admin/outreach/leads/creators?limit=1', '/api/admin/outreach/claim?type=creator']) {
          const res = await call('GET', p, auth)
          assert.equal(res.status, 403, `${label} on ${p}: ${res.status}`)
          assert.equal(res.json?.code, 'no_staff_access', `${label} on ${p}`)
        }
        assert.equal((await call('GET', '/api/dashboard/action-needed', auth)).status, 200, `${label}: brand API still works`)
      }
      if (promotedAdminToken) {
        const page = await call('GET', '/admin/outreach', { cookie: promotedAdminToken, manual: true })
        assert.ok(page.status >= 300 && page.status < 400 && page.location.includes('/admin/no-access'), `admin page → no-access, got ${page.status} ${page.location}`)
        const me = await call('GET', '/api/admin/auth/me', { cookie: promotedAdminToken })
        assert.equal(me.status, 403)
        assert.equal(me.json?.code, 'no_staff_access')
        assert.ok(!redirectedToOutreach(await call('GET', '/dashboard/brand', { cookie: promotedAdminToken, manual: true })), 'brand dashboard still opens')
      }

      const token = await userLogin()
      assert.equal(claimsOf(token).role, 'user')
      assert.equal((await call('GET', '/api/dashboard/action-needed', { bearer: token })).status, 200)
      assert.equal((await call('GET', '/api/admin/outreach/team', { bearer: token })).status, 403, 'outreach section closed')
    })
  } finally {
    if (onTeam) {
      await call('DELETE', `/api/admin/outreach/team/${encodeURIComponent(userId)}`, { cookie: SUPER, body: { reason: 'outreach-check promotion test cleanup' } })
      console.log('\nCleanup: removed the test brand from the team again.')
    }
  }
}

// ─── Cuto: the daily briefing it takes over from Agent 7 (pure) ──────────────

async function cutoChecks() {
  console.log('\nCuto briefing checks (pure)\n')
  const c = await import(tsUrl('src/lib/outreach/cuto-rules.ts'))
  const ak = await import(tsUrl('src/lib/agent-access.ts'))
  const O = '/api/admin/outreach'

  await check('cuto scopes: its briefing and report only; the briefing key never reaches them', () => {
    const cuto = ak.DEFAULT_AGENT_SCOPES.cuto
    for (const [m, p] of [['GET', O + '/briefing/cuto'], ['POST', O + '/briefing/cuto/report'], ['POST', O + '/agent-runs']]) {
      assert.ok(ak.scopeAllows(cuto, m, p), m + ' ' + p)
    }
    assert.deepEqual(cuto, ['cuto:fetch', 'cuto:report', 'cuto:shortlist', 'sightings:write', 'discovery:candidates', 'runs:write'])
    assert.ok(ak.scopeAllows(cuto, 'POST', O + '/discovery/candidates'), 'cuto sends discovery candidates')
    for (const [m, p] of [['GET', O + '/discovery/candidates'], ['GET', O + '/discovery/queue'], ['POST', O + '/discovery/candidates/x/pass'],
      ['POST', O + '/discovery/candidates/x/claim'], ['POST', O + '/discovery/requests'], ['GET', O + '/discovery/backup']]) {
      assert.ok(!ak.scopeAllows(cuto, m, p), 'cuto never checks or decides: ' + m + ' ' + p)
    }
    const cd = ak.DEFAULT_AGENT_SCOPES.creator_discovery
    assert.ok(ak.scopeAllows(cd, 'GET', O + '/discovery/backup'), 'the YouTube job reads the backup gate')
    assert.ok(!ak.scopeAllows(cd, 'POST', O + '/discovery/candidates'), 'the YouTube job sends no candidates')
    assert.ok(ak.scopeAllows(cuto, 'POST', O + '/briefing/cuto/shortlist-review'), 'cuto reviews shortlists')
    assert.ok(!ak.scopeAllows(cuto, 'POST', O + '/briefs/x/shortlist') && !ak.scopeAllows(cuto, 'PATCH', O + '/approvals/x'), 'cuto never builds or decides a shortlist')
    assert.ok(ak.scopeAllows(cuto, 'POST', O + '/sightings'), 'cuto records sightings')
    assert.ok(!ak.scopeAllows(cuto, 'DELETE', O + '/sightings/abc') && !ak.scopeAllows(cuto, 'POST', O + '/signals'), 'cuto never removes sightings or adds other signals')
    assert.ok(!ak.scopeAllows(['cuto:fetch'], 'POST', O + '/briefing/cuto/report'), 'fetch scope can not report')
    assert.ok(!ak.scopeAllows(['cuto:report'], 'GET', O + '/briefing/cuto'), 'report scope can not fetch')
    assert.ok(ak.scopeAllows(['cuto:briefing'], 'GET', O + '/briefing/cuto') && ak.scopeAllows(['cuto:briefing'], 'POST', O + '/briefing/cuto/report'), 'the 1.0 name still works')
    for (const [m, p] of [['GET', O + '/briefing'], ['GET', O + '/briefing/alerts'], ['GET', O + '/briefing/cuto/status'],
      ['POST', O + '/briefing/handover'], ['POST', O + '/briefing/cuto'], ['GET', O + '/leads/creators'], ['POST', O + '/approvals'],
      ['GET', O + '/briefing/cuto/../../team']]) {
      assert.ok(!ak.scopeAllows(cuto, m, p), m + ' ' + p)
    }
    const briefing = ak.DEFAULT_AGENT_SCOPES.briefing
    assert.ok(!ak.scopeAllows(briefing, 'GET', O + '/briefing/cuto'))
    assert.ok(!ak.scopeAllows(briefing, 'POST', O + '/briefing/cuto/report'))
    assert.ok(ak.DEFAULT_AGENT_SCOPES.writer.includes('runs:write'))
    assert.ok(ak.DEFAULT_AGENT_SCOPES.seo_research.includes('runs:write'))
  })

  await check('cuto: no email addresses or phone numbers; dates and amounts stay', () => {
    assert.equal(c.scrubPersonal('Write to sara@brand.io or +44 20 7946 0958 today'), 'Write to [email] or [phone] today')
    assert.equal(c.scrubPersonal('Call 03001234567'), 'Call [phone]')
    assert.equal(c.scrubPersonal('Posting 2026-12-12 at 18:30, budget 1500 USD'), 'Posting 2026-12-12 at 18:30, budget 1500 USD')
    assert.equal(c.safeName('sara@brand.io'), null)
    assert.equal(c.safeName('Sara Khan'), 'Sara Khan')
    assert.equal(c.safeName('Sara Khan'), 'Sara Khan', 'no regex state between calls')
  })

  await check('cuto: priority score puts opt-outs, then urgent, then value and deadlines first', () => {
    const now = new Date('2026-12-12T12:00:00Z')
    const at = '2026-12-12T11:00:00Z'
    const optOut = c.priorityScore({ priority: 'opt_out', created_at: at }, now)
    const urgent = c.priorityScore({ priority: 'urgent', created_at: at }, now)
    const normal = c.priorityScore({ priority: 'normal', created_at: at }, now)
    const valued = c.priorityScore({ priority: 'normal', created_at: at, value_usd: 5000 }, now)
    const due = c.priorityScore({ priority: 'normal', created_at: at, deadline: '2026-12-12T20:00:00Z' }, now)
    assert.ok(optOut > urgent && urgent > normal, `${optOut} ${urgent} ${normal}`)
    assert.ok(valued > normal && due > normal)
    assert.ok(c.priorityScore({ priority: 'urgent', created_at: '2026-01-01T00:00:00Z', value_usd: 1e9, deadline: at }, now) <= 200)
    assert.ok(c.estMinutes('reply') > 0 && c.estMinutes('no_such_type') === 3)
  })

  await check('cuto: tomorrow lists the planned runs of that Karachi day, SEO only on Monday / Thursday', () => {
    const mon = c.plannedRuns('2026-12-14') // Monday
    assert.ok(mon.some((r) => r.agent === 'seo' && r.what.includes('Monday')))
    assert.ok(mon.some((r) => r.agent === 'briefing' && r.at === '2026-12-14T16:15:00.000Z'))
    assert.equal(mon.filter((r) => r.agent === 'outreach').length, 4)
    assert.ok(!c.plannedRuns('2026-12-15').some((r) => r.agent === 'seo'))
    assert.deepEqual(mon.map((r) => r.at), [...mon.map((r) => r.at)].sort())
  })

  // A day in the matching window: fetched 20:52 PKT, posted 21:05 PKT.
  const fetched = '2026-12-12T15:52:00Z'
  const crm = (asOf) => [{ name: 'crm', as_of: asOf, stale_after_minutes: 180, affects_packet: true },
    { name: 'search_console', as_of: '2026-12-09T23:59:59+05:00', stale_after_minutes: 5760, affects_packet: false }]
  const digest = {
    schema_version: '1.1', briefing_date: '2026-12-12', generated_at: fetched, top_ids: ['a1', 'a2', 'a3', 'a4', 'a5'], decision_total: 8,
    others_by_type: { reply: 2, seo_proposal: 1 },
    numbers: { decisions_pending: 8, sent_today: 40, replies_today: 5, opt_outs_today: 1, reply_rate_7d: 12.5 },
    due_deals: ['B-0001'], urgent_replies: ['reply:B-0002'], high_problems: ['mailbox:mb1'], sources: crm(fetched), quiet: false,
  }
  const good = {
    briefing_date: '2026-12-12', delivered_at: '2026-12-12T16:05:00Z', decisions_top: ['a1', 'a2', 'a3', 'a4', 'a5'], decision_count: 8,
    others_by_type: { reply: 2, seo_proposal: 1 },
    numbers: { decisions_pending: 8, sent_today: 40, replies_today: 5, opt_outs_today: 1, reply_rate_7d: 12.5 },
    deals: ['B-0001'], notable: ['reply:B-0002'], problems: ['mailbox:mb1'], stale_flagged: false,
  }
  const failed = (r) => r.checks.filter((x) => !x.ok).map((x) => x.key)

  await check('cuto 1.6: schema version, display contract and the named scopes', () => {
    assert.equal(c.CUTO_SCHEMA_VERSION, '1.6')
    assert.equal(c.CUTO_TOP_N, 5)
    assert.ok(!JSON.stringify(c.CUTO_DOCS).toLowerCase().includes('every decision'), 'no "show every decision"')
    assert.deepEqual(Object.keys(c.CUTO_DOCS.scopes), ['cuto:fetch', 'cuto:report', 'sightings:write', 'cuto:shortlist', 'discovery:candidates', 'runs:write'])
    assert.ok(c.CUTO_DOCS.candidates.includes('never open YouTube'), 'candidates: never open platform pages')
    assert.ok(c.CUTO_DOCS.candidates.includes('never a phone number'))
    assert.ok(c.CUTO_DOCS.discovery.includes('request_id'))
    assert.ok(c.CUTO_DOCS.shortlists.includes('never change creators, rates, fees or totals'))
    assert.ok(c.CUTO_DOCS.failed_fetch.includes('do not send a report'))
    assert.ok(c.CUTO_DOCS.delivery.includes('not opened or read'))
  })

  await check('cuto 1.5 sender section: counts, mailboxes by label never by address, alerts', () => {
    const now = new Date('2027-01-04T10:00:00Z')
    const input = {
      modes: { brand: 'approve_each', creator: 'off' }, paused: null, gate: { ok: true, items: [{ key: 'privacy_approved', ok: true }] },
      capacity: { brand: 5, creator: 3, total: 8 },
      counts: { pending_approval: 4, approved: 2, claimed: 0, unknown: 1, sent_today: 3, failed_today: 0, cancelled_today: 1 },
      bounces: { sends: 20, bounces: 0, complaints: 0, tripped: false },
      mailboxes: [{ id: 'mb1', address: 'faizan@trysend.co', sending: true, paused: false, pause_reason: null, cap_brands_today: 5, cap_creators_today: 3, sent_today: 3 }],
      runner: { last_run_at: '2027-01-04T08:30:00Z', last_status: 'ok' },
    }
    const s = c.cutoSenderSection(input, 'https://infoishai.com', now)
    assert.ok(!JSON.stringify(s).includes('@'), 'no address anywhere')
    assert.equal(s.mailboxes[0].mailbox_label, 'faizan mailbox')
    assert.deepEqual(s.queued, { pending_approval: 4, approved: 2, sending_now: 0 })
    assert.equal(s.runner.quiet, true, '90 minutes with approved emails waiting')
    assert.equal(s.alerts.length, 2, 'not sure + runner quiet')
    const calm = c.cutoSenderSection({ ...input, counts: { ...input.counts, unknown: 0, approved: 0 } }, 'https://infoishai.com', now)
    assert.deepEqual(calm.alerts, [])
    assert.equal(c.cutoSenderSection({ ...input, paused: { at: 'x', reason: 'bounce_gate' } }, '', now).alerts[0].includes('bounce gate'), true)
    assert.ok(c.CUTO_DOCS.sender.includes('never send email'))
  })

  await check('cuto comparison: a faithful briefing passes all five checks', () => {
    const r = c.compareCutoBriefing(digest, good, fetched)
    assert.ok(r.pass, JSON.stringify(r.checks))
    assert.deepEqual(r.checks.map((x) => x.key), ['accuracy', 'omissions', 'ranking', 'stale_data', 'delivery'])
  })

  await check('cuto comparison: each kind of mistake fails its own check', () => {
    assert.deepEqual(failed(c.compareCutoBriefing(digest, { ...good, numbers: { ...good.numbers, sent_today: 41 } }, fetched)), ['accuracy'])
    assert.deepEqual(failed(c.compareCutoBriefing(digest, { ...good, decision_count: 5 }, fetched)), ['accuracy'])
    assert.deepEqual(failed(c.compareCutoBriefing(digest, { ...good, others_by_type: { reply: 3 } }, fetched)), ['accuracy'])
    assert.deepEqual(failed(c.compareCutoBriefing(digest, { ...good, others_by_type: { reply: 2, seo_proposal: 1, task: 0 } }, fetched)), [], 'a zero count equals a missing type')
    assert.deepEqual(failed(c.compareCutoBriefing(digest, { ...good, numbers: { ...good.numbers, reply_rate_7d: 12.54 } }, fetched)), [], 'floats within 0.1')
    const noOpt = { ...good.numbers }; delete noOpt.opt_outs_today
    assert.deepEqual(failed(c.compareCutoBriefing(digest, { ...good, numbers: noOpt }, fetched)), ['omissions'])
    assert.deepEqual(failed(c.compareCutoBriefing(digest, { ...good, deals: [] }, fetched)), ['omissions'])
    assert.deepEqual(failed(c.compareCutoBriefing(digest, { ...good, notable: ['B-0002'] }, fetched)), ['omissions'], 'replies by reply_id')
    assert.deepEqual(failed(c.compareCutoBriefing(digest, { ...good, problems: [] }, fetched)), ['omissions'])
    assert.deepEqual(failed(c.compareCutoBriefing(digest, { ...good, decisions_top: ['a2', 'a1', 'a3', 'a4', 'a5'] }, fetched)), ['ranking'])
    assert.deepEqual(failed(c.compareCutoBriefing(digest, { ...good, decisions_top: ['a1', 'a2', 'a3', 'a5', 'a4'] }, fetched)), ['ranking'], 'the whole top 5 in order')
    assert.deepEqual(failed(c.compareCutoBriefing(digest, { ...good, decisions_top: ['a1', 'a2', 'a3', 'a4', 'a9'] }, fetched)).sort(), ['omissions', 'ranking'])
    assert.deepEqual(failed(c.compareCutoBriefing(digest, { ...good, delivered_at: '2026-12-12T16:20:00Z' }, fetched)), ['delivery'])
    assert.deepEqual(failed(c.compareCutoBriefing(digest, { ...good, stale_flagged: true }, fetched)), ['stale_data'])
  })

  await check('cuto freshness: from each source as_of, strictly more than the threshold, only the CRM makes it stale', () => {
    const at = '2026-12-12T16:05:00Z'
    const exact = c.packetFreshness(crm('2026-12-12T13:05:00Z'), at) // exactly 180 minutes
    assert.equal(exact.status, 'fresh', 'exactly 180 minutes is not stale')
    const over = c.packetFreshness(crm('2026-12-12T13:04:59Z'), at)
    assert.equal(over.status, 'stale')
    assert.equal(over.stale_at, '2026-12-12T16:04:59.000Z')
    assert.equal(c.packetFreshness(crm(fetched), at).sources[1].is_stale, false, 'Search Console 3 days behind is its normal lag')
    const lag = [crm(fetched)[0], { name: 'search_console', as_of: '2026-12-06T23:59:59+05:00', stale_after_minutes: 5760, affects_packet: false }]
    const p = c.packetFreshness(lag, at)
    assert.equal(p.status, 'partial', 'Search Console lag only makes it partial')
    assert.equal(p.notes.length, 1)
    assert.equal(c.packetFreshness([], at).status, 'fresh')
  })

  await check('cuto stale_flagged: true exactly when the packet is stale at delivery, never from the fetch time', () => {
    // CRM read at 17:30 PKT, fetched (logged) at 20:52: stale at a 21:05 delivery.
    const old = { ...digest, sources: crm('2026-12-12T12:30:00Z') }
    assert.deepEqual(failed(c.compareCutoBriefing(old, good, fetched)), ['stale_data'])
    assert.ok(c.compareCutoBriefing(old, { ...good, stale_flagged: true }, fetched).pass)
    // Search Console lag alone: partial, not stale, so not flagged.
    const lag = { ...digest, sources: [crm(fetched)[0], { name: 'search_console', as_of: '2026-12-01T23:59:59+05:00', stale_after_minutes: 5760, affects_packet: false }] }
    assert.ok(c.compareCutoBriefing(lag, good, fetched).pass)
    assert.deepEqual(failed(c.compareCutoBriefing(lag, { ...good, stale_flagged: true }, fetched)), ['stale_data'])
    // A 1.0 digest without sources: the CRM as of the fetch.
    const v10 = { ...digest }; delete v10.sources
    assert.ok(c.compareCutoBriefing(v10, good, fetched).pass)
  })

  await check('cuto window: fetch at 20:50 or later, delivery 20:55 to 21:15:00 PKT', () => {
    const w = (f, d) => c.inDeliveryWindow('2026-12-12', f, d).ok
    assert.ok(w('2026-12-12T15:50:00Z', '2026-12-12T15:55:00Z'), '20:50 fetch, 20:55 delivery')
    assert.ok(w('2026-12-12T15:50:00Z', '2026-12-12T16:15:00Z'), '21:15:00 counts')
    assert.ok(!w('2026-12-12T15:49:00Z', '2026-12-12T16:00:00Z'), 'fetched 20:49')
    assert.ok(!w('2026-12-12T15:50:00Z', '2026-12-12T15:54:00Z'), 'delivered 20:54')
    assert.ok(!w('2026-12-12T15:50:00Z', '2026-12-12T16:15:30Z'), 'delivered 21:15:30')
    assert.ok(!w('2026-12-11T15:50:00Z', '2026-12-12T16:00:00Z'), 'fetched the day before')
    assert.ok(c.deliveredByDeadline('2026-12-12', '2026-12-12T16:15:00Z'))
    assert.ok(!c.deliveredByDeadline('2026-12-12', '2026-12-12T16:15:01Z'))
  })

  await check('cuto delivery: the 21:15 fallback keys on the delivery report, never on the fetch', () => {
    const day = '2026-12-12'
    const okFetch = { id: 'f1', status: 'ok', started_at: '2026-12-12T16:02:00Z', briefing_date: day, crm_as_of: '2026-12-12T16:02:00Z' }
    const report = (o = {}) => ({ fetch_run_id: 'f1', briefing_date: day, delivered_at: '2026-12-12T16:05:00Z', delivery_channel: 'muse_app', reported_at: '2026-12-12T16:05:10Z', ...o })
    // Fetch ok + no report: not confirmed, the fallback sends.
    const noReport = c.cutoDelivery(day, [okFetch], [])
    assert.equal(noReport.status, 'no_report'); assert.equal(noReport.confirmed, false)
    // Fetch ok + report: confirmed, no fallback.
    const ok = c.cutoDelivery(day, [okFetch], [report()])
    assert.equal(ok.status, 'confirmed'); assert.ok(ok.confirmed && ok.in_window && ok.channel === 'muse_app', ok.detail)
    // Report without a fetch: not confirmed.
    assert.equal(c.cutoDelivery(day, [], [report()]).status, 'no_fetch')
    assert.equal(c.cutoDelivery(day, [okFetch], [report({ fetch_run_id: 'other' })]).status, 'no_fetch')
    // A report for yesterday's packet, a failed fetch, a stale packet, after 21:15.
    assert.equal(c.cutoDelivery(day, [{ ...okFetch, briefing_date: '2026-12-11' }], [report()]).status, 'no_fetch')
    assert.equal(c.cutoDelivery(day, [{ ...okFetch, status: 'error' }], [report()]).status, 'fetch_failed')
    assert.equal(c.cutoDelivery(day, [{ ...okFetch, status: 'error' }], []).status, 'fetch_failed')
    assert.equal(c.cutoDelivery(day, [{ ...okFetch, crm_as_of: '2026-12-12T13:04:00Z' }], [report()]).status, 'stale', 'stale from the CRM as_of')
    assert.equal(c.cutoDelivery(day, [{ ...okFetch, crm_as_of: '2026-12-12T13:05:00Z' }], [report()]).status, 'confirmed', 'exactly 180 minutes is fresh')
    assert.equal(c.cutoDelivery(day, [okFetch], [report({ delivered_at: '2026-12-12T16:16:00Z' })]).status, 'late')
    assert.equal(c.cutoDelivery(day, [], []).status, 'no_report')
    // Posted at 19:00 PKT with fresh data: the fallback does not send, but it is no matching day.
    const early = c.cutoDelivery(day, [{ ...okFetch, started_at: '2026-12-12T13:55:00Z', crm_as_of: '2026-12-12T13:55:00Z' }], [report({ delivered_at: '2026-12-12T14:00:00Z' })])
    assert.ok(early.confirmed && !early.in_window, early.detail)
    // One good report wins over a bad one the same day.
    assert.ok(c.cutoDelivery(day, [okFetch], [report({ fetch_run_id: 'x' }), report()]).confirmed)
    assert.deepEqual([...c.CUTO_DELIVERY_CHANNELS], ['muse_app'])
    const split = c.cutoRunRows([
      { id: 'f1', status: 'ok', started_at: okFetch.started_at, counts: { kind: 'briefing_fetch', briefing_date: day, digest: { sources: crm(okFetch.started_at) } } },
      { id: 'r1', status: 'ok', started_at: '2026-12-12T16:05:10Z', counts: { kind: 'briefing_report', mode: 'live', briefing_date: day, fetch_run_id: 'f1', delivered_at: '2026-12-12T16:05:00Z', delivery_channel: 'muse_app' } },
      { id: 'x', status: 'ok', started_at: okFetch.started_at, counts: { mode: 'other' } },
    ])
    assert.equal(split.fetches.length, 1); assert.equal(split.reports.length, 1)
    assert.equal(split.fetches[0].crm_as_of, okFetch.started_at)
    assert.ok(c.cutoDelivery(day, split.fetches, split.reports).confirmed)
  })

  await check('cuto test mode: test fetches and reports never count for delivery', () => {
    const day = '2026-12-12'
    const rows = c.cutoRunRows([
      { id: 't1', status: 'ok', started_at: '2026-12-12T16:00:00Z', counts: { kind: 'briefing_fetch', mode: 'test', briefing_date: day } },
      { id: 't2', status: 'ok', started_at: '2026-12-12T16:05:00Z', counts: { kind: 'briefing_report', mode: 'test', briefing_date: day, fetch_run_id: 't1', delivered_at: '2026-12-12T16:04:00Z', delivery_channel: 'muse_app' } },
    ])
    assert.equal(rows.fetches.length + rows.reports.length, 0)
    assert.equal(c.cutoDelivery(day, rows.fetches, rows.reports).status, 'no_report')
    assert.deepEqual([...c.CUTO_REPORT_MODES], ['live', 'test'])
  })

  await check('cuto packet: quiet days, deals order, unique keys, money in major units', () => {
    assert.ok(c.isQuietDay({ decisions: 2, notable: 0, high_problems: 0 }))
    assert.ok(!c.isQuietDay({ decisions: 3, notable: 0, high_problems: 0 }))
    assert.ok(!c.isQuietDay({ decisions: 0, notable: 1, high_problems: 0 }))
    assert.ok(!c.isQuietDay({ decisions: 0, notable: 0, high_problems: 1 }))
    const d = (lead_id, due_date, amount) => ({ lead_id, due_date, value: amount === null ? null : { amount } })
    const order = c.orderDeals([d('B-4', null, 9000), d('B-3', '2026-12-14', 100), d('B-2', '2026-12-13', null), d('B-1', '2026-12-14', 550)])
    assert.deepEqual(order.map((x) => x.lead_id), ['B-2', 'B-1', 'B-3', 'B-4'])
    assert.deepEqual(c.uniqueBy([{ k: 'a' }, { k: 'b' }, { k: 'a' }], (x) => x.k).length, 2)
    assert.equal(c.money(550), 550); assert.equal(c.money(12.345), 12.35)
    assert.equal(c.CUTO_DEALS_MAX, 20)
  })

  await check('cuto streak: matching days in a row; quiet days skipped, a miss ends it', () => {
    const days = (list) => list.map(([date, pass, quiet]) => ({ date, pass, quiet: !!quiet }))
    assert.equal(c.cutoStreak(days([['2026-12-11', true], ['2026-12-10', true], ['2026-12-09', true]]), '2026-12-12').streak, 3)
    assert.equal(c.cutoStreak(days([['2026-12-12', true], ['2026-12-11', true]]), '2026-12-12').streak, 2)
    assert.equal(c.cutoStreak(days([['2026-12-12', false], ['2026-12-11', true]]), '2026-12-12').streak, 0)
    assert.equal(c.cutoStreak(days([['2026-12-11', true], ['2026-12-09', true]]), '2026-12-12').streak, 1, 'a day with no result ends it')
    const q = c.cutoStreak(days([['2026-12-11', true], ['2026-12-10', true, true], ['2026-12-09', true], ['2026-12-08', false, true]]), '2026-12-12')
    assert.equal(q.streak, 2, 'a quiet day neither counts nor breaks')
    assert.deepEqual(q.dates, ['2026-12-11', '2026-12-09'])
    assert.deepEqual(q.quiet_skipped, ['2026-12-10'])
    assert.equal(c.CUTO_STREAK_NEEDED, 5)
  })
}

// ─── Agents: keys, scopes, approvals (outreach_agents_migration.sql) ─────────

async function agentChecks() {
  console.log('\nAgent key checks (pure)\n')
  const ak = await import(tsUrl('src/lib/agent-access.ts'))
  const O = '/api/admin/outreach'

  await check('agent keys: iak_<8 hex>_<43 chars>, random, prefix kept, SHA-256 hex hash', async () => {
    const a = ak.generateAgentKey()
    const b = ak.generateAgentKey()
    assert.ok(ak.isAgentKeyFormat(a), a.slice(0, 13))
    assert.notEqual(a, b)
    assert.equal(ak.agentKeyPrefix(a), a.slice(0, 12))
    const h = await ak.hashAgentKey(a)
    assert.match(h, /^[0-9a-f]{64}$/)
    assert.equal(h, await ak.hashAgentKey(a))
    assert.notEqual(h, await ak.hashAgentKey(b))
    assert.ok(!ak.isAgentKeyFormat('iak_123'))
    assert.ok(!ak.isAgentKeyFormat('eyJhbGciOiJIUzI1NiJ9.x.y'))
  })

  await check('approval tag: from the CRM lead type and sender role, never "Brand reply" on a creator', () => {
    const t = rules.approvalTagLabel
    assert.equal(t('urgent', 'creator', 'creator'), 'Creator reply · needs you', 'a creator with rates (C-2272)')
    assert.equal(t('urgent', 'creator', 'brand'), 'Creator reply · needs you', 'CRM lead type wins over the classifier')
    assert.equal(t('urgent', 'creator', 'agency_or_manager'), "Creator's manager · needs you")
    assert.equal(t('urgent', 'creator', undefined), 'Creator reply · needs you', 'old items without sender_kind')
    assert.equal(t('urgent', 'brand', 'creator'), 'Brand reply · urgent')
    assert.equal(t('normal', 'partner', null), 'Agency reply')
    assert.equal(t('urgent', null, 'brand'), 'Brand inbound · urgent')
    assert.equal(t('normal', null, 'agency_or_manager'), 'Agency inbound')
    assert.equal(t('normal', null, 'unknown'), 'Unmatched sender')
    assert.equal(t('opt_out', 'creator', 'creator'), 'Opt-out')
    assert.equal(t('normal', 'creator', 'creator'), 'Creator reply')
    // Agencies and managers (AI Promo C-2231, TalenTube C-2266, Evan Burger
    // C-2272, Sharbel's assistant C-2280) are never brand items.
    const b = rules.isBrandItem
    assert.equal(b('creator', 'agency_or_manager'), false)
    assert.equal(b('creator', 'brand'), false, 'the CRM lead type wins')
    assert.equal(b(null, 'agency_or_manager'), false)
    assert.equal(b(null, 'creator'), false)
    assert.equal(b(null, null), false, 'urgent alone is not a brand')
    assert.equal(b('partner', 'brand'), false)
    assert.equal(b('brand', 'agency_or_manager'), true)
    assert.equal(b(null, 'brand'), true)
    assert.equal(t('urgent', null, 'agency_or_manager'), 'Agency inbound · needs you')
  })

  await check('scopes: reads, approvals and runs allowed; every lead / partner / team write refused', () => {
    const all = ak.DEFAULT_AGENT_SCOPES.outreach
    const yes = [
      ['GET', O + '/mailboxes'], ['GET', O + '/check-duplicate'], ['GET', O + '/leads/creators/C-0012'],
      ['GET', O + '/leads/brands/B-0003/contacts'], ['GET', O + '/leads/creators/C-0012/managers'],
      ['GET', O + '/partners'], ['GET', O + '/partners/P-0001'], ['GET', O + '/database/creators/C-0012'],
      ['POST', O + '/approvals'], ['GET', O + '/approvals'], ['POST', O + '/agent-runs'],
      ['PATCH', O + '/agent-runs/abc-123'], ['GET', O + '/agent-runs/latest'], ['GET', O + '/agent-runs/usage'], ['POST', O + '/learnings'],
    ]
    for (const [m, p] of yes) {assert.ok(ak.scopeAllows(all, m, p), m + ' ' + p)}
    const no = [
      ['POST', O + '/leads/creators'], ['PATCH', O + '/leads/creators/C-0012'], ['POST', O + '/actions'],
      ['PATCH', O + '/approvals/abc'], ['GET', O + '/team'], ['POST', O + '/agents'], ['DELETE', O + '/agent-keys/x'],
      ['POST', O + '/partners'], ['GET', O + '/export/already-in-sheet'], ['POST', O + '/claim'],
      ['GET', O + '/leads/creators/C-0012/../../team'], ['GET', '/api/admin/users'],
    ]
    for (const [m, p] of no) {assert.ok(!ak.scopeAllows(all, m, p), m + ' ' + p)}
    assert.ok(!ak.scopeAllows(['leads:read'], 'POST', O + '/approvals'), 'a key without approvals:write can not add items')
    assert.ok(!ak.scopeAllows([], 'GET', O + '/mailboxes'))
    assert.ok(!ak.scopeAllows(['no_such_scope'], 'GET', O + '/mailboxes'))
  })

  await check('briefing scope: Agent 7 reads the briefing and alerts, records runs, writes nothing else', () => {
    const b = ak.DEFAULT_AGENT_SCOPES.briefing
    for (const [m, p] of [['GET', O + '/briefing'], ['GET', O + '/briefing/alerts'], ['POST', O + '/agent-runs'], ['GET', O + '/agent-runs/latest'], ['GET', O + '/agent-runs/usage']]) {
      assert.ok(ak.scopeAllows(b, m, p), m + ' ' + p)
    }
    for (const [m, p] of [['POST', O + '/approvals'], ['GET', O + '/approvals'], ['POST', O + '/learnings'], ['GET', O + '/leads/creators'], ['POST', O + '/briefing'], ['GET', O + '/briefing/x']]) {
      assert.ok(!ak.scopeAllows(b, m, p), m + ' ' + p)
    }
    assert.ok(!ak.scopeAllows(ak.DEFAULT_AGENT_SCOPES.outreach, 'GET', O + '/briefing'), 'Agent 5 has no briefing:read')
  })

  await check('YouTube data due: not cleared and reaching 28 days within 2 days', () => {
    const now = new Date('2026-12-12T12:00:00Z')
    assert.equal(rules.ytDueCutoff(now).toISOString(), '2026-11-16T12:00:00.000Z')
    assert.equal(rules.YT_CLEAR_DAYS, 28)
  })

  await check('contact role tag: decision_maker / marketing / partnerships / unknown, empty = unknown, anything else refused', () => {
    assert.deepEqual([...rules.CONTACT_ROLE_TAGS], ['decision_maker', 'marketing', 'partnerships', 'unknown'])
    assert.equal(rules.validateContactFields({ email: 'a@b.co', role_tag: 'marketing' }, false).values.role_tag, 'marketing')
    assert.equal(rules.validateContactFields({ role_tag: '' }, true).values.role_tag, 'unknown')
    assert.equal(rules.validateContactFields({ role_tag: null }, true).values.role_tag, 'unknown')
    assert.ok(rules.validateContactFields({ role_tag: 'ceo' }, true).errors.role_tag)
    assert.ok(!('role_tag' in rules.validateContactFields({ email: 'a@b.co' }, false).values), 'not sent: the database default applies')
  })

  await check('agent accounts: <agent>@agents.invalid, never a real address', () => {
    assert.equal(ak.agentEmail('outreach'), 'outreach@agents.invalid')
    assert.equal(ak.agentFromEmail('outreach@agents.invalid'), 'outreach')
    assert.equal(ak.agentFromEmail('outreach@infoishai.com'), null)
  })

  await check('agent types: each its own account and its own default key scopes', () => {
    assert.notEqual(ak.agentEmail('briefing'), ak.agentEmail('outreach'))
    for (const n of ak.AGENT_NAMES) {assert.equal(ak.agentFromEmail(ak.agentEmail(n)), n)}
    assert.deepEqual([...ak.DEFAULT_AGENT_SCOPES.briefing].sort(), ['briefing:read', 'runs:write'])
    assert.ok(!ak.DEFAULT_AGENT_SCOPES.briefing.some((s) => ak.DEFAULT_AGENT_SCOPES.outreach.includes(s) && s !== 'runs:write'))
  })
}

// Agent keys over HTTP. Needs AGENT_KEY (an outreach agent key from the Team
// page) in .env.test.local; ADMIN_TOKEN or SUPER_ADMIN_TOKEN adds the
// approval decision checks; SUPER_ADMIN_TOKEN adds the revoked-key check.
// WRITES DATA: two question items in the approval queue (decided at once,
// none left pending) and one extra key, revoked at once. With
// SUPER_ADMIN_TOKEN it also adds the outreach and briefing agent accounts
// when missing and makes one briefing key, revoked at once.
async function agentHttpChecks() {
  const fileEnv = loadEnvFile(path.join(REPO_ROOT, '.env.test.local'))
  const getEnv = (k) => process.env[k] ?? fileEnv[k] ?? ''
  const BASE_URL = getEnv('BASE_URL') || 'http://localhost:3000'
  const KEY = getEnv('AGENT_KEY')
  const ADMIN = getEnv('SUPER_ADMIN_TOKEN') || getEnv('ADMIN_TOKEN')
  const SUPER = getEnv('SUPER_ADMIN_TOKEN')
  console.log('\nAgent HTTP checks against ' + BASE_URL + ' (writes data)\n')
  if (!KEY) {
    skip('agent key checks', 'AGENT_KEY not set in .env.test.local')
    return
  }
  const call = async (method, urlPath, { bearer, cookie, body } = {}) => {
    const h = { 'Content-Type': 'application/json' }
    if (bearer) {h.Authorization = 'Bearer ' + bearer}
    if (cookie) {h.Cookie = 'auth_token=' + cookie}
    const res = await fetch(BASE_URL + urlPath, { method, headers: h, body: body ? JSON.stringify(body) : undefined })
    let json = null
    try { json = await res.json() } catch { /* non-JSON */ }
    return { status: res.status, json }
  }
  const O = '/api/admin/outreach'
  const ping = await call('GET', O + '/mailboxes', { bearer: KEY }).catch(() => null)
  if (!ping) {
    skip('agent key checks', 'no server at ' + BASE_URL)
    return
  }

  await check('agent key: reads mailboxes, duplicates, usage', async () => {
    assert.equal(ping.status, 200, JSON.stringify(ping.json))
    assert.equal((await call('GET', O + '/check-duplicate?type=creator&email=nobody%40outreach-check.invalid', { bearer: KEY })).status, 200)
    const u = await call('GET', O + '/agent-runs/usage', { bearer: KEY })
    assert.equal(u.status, 200)
    assert.equal(typeof u.json.cost.spent_usd, 'number')
  })

  await check('agent key: writes and other sections refused (403), a bad key 401', async () => {
    assert.equal((await call('POST', O + '/leads/creators', { bearer: KEY, body: { name: 'x' } })).status, 403)
    assert.equal((await call('GET', O + '/team', { bearer: KEY })).status, 403)
    assert.equal((await call('PATCH', O + '/approvals/x', { bearer: KEY, body: { decision: 'approve' } })).status, 403)
    assert.equal((await call('GET', '/api/admin/users', { bearer: KEY })).status, 403)
    assert.equal((await call('GET', '/api/dashboard/action-needed', { bearer: KEY })).status, 403)
    const bad = 'iak_00000000_' + 'A'.repeat(43)
    assert.equal((await call('GET', O + '/mailboxes', { bearer: bad })).status, 401)
  })

  const tag = 'agentcheck' + Date.now()
  const ids = []
  await check('approvals: an agent adds an item; the same dedupe key adds nothing; bad payloads refused', async () => {
    const item = { type: 'question', priority: 'normal', note: 'outreach-check ' + tag, context: { category: 'other' }, dedupe_key: 'check:' + tag + ':1' }
    const a = await call('POST', O + '/approvals', { bearer: KEY, body: item })
    assert.equal(a.status, 201, JSON.stringify(a.json))
    ids.push(a.json.approval.id)
    const again = await call('POST', O + '/approvals', { bearer: KEY, body: item })
    assert.equal(again.status, 200)
    assert.equal(again.json.duplicate, true)
    const b = await call('POST', O + '/approvals', { bearer: KEY, body: { ...item, dedupe_key: 'check:' + tag + ':2' } })
    assert.equal(b.status, 201)
    ids.push(b.json.approval.id)
    assert.equal((await call('POST', O + '/approvals', { bearer: KEY, body: { type: 'status_change', lead_type: 'creator', lead_id: 'C-0', payload: { action: 'signed_up' } } })).status, 404, 'unknown lead')
    assert.equal((await call('POST', O + '/approvals', { bearer: KEY, body: { type: 'opt_out', payload: { dnc: { key_type: 'email', value: 'not-an-email' } } } })).status, 400)
    assert.equal((await call('POST', O + '/approvals', { bearer: KEY, body: { ...item, context: { secret: 1 } } })).status, 400, 'context keys are fixed')
  })

  if (!ADMIN) {
    skip('approval decisions', 'ADMIN_TOKEN / SUPER_ADMIN_TOKEN not set')
  } else if (ids.length === 2) {
    await check('approvals: approve is idempotent, a different decision after it is 409, reject needs a note', async () => {
      const p = (id, body) => call('PATCH', O + '/approvals/' + id, { cookie: ADMIN, body })
      const first = await p(ids[0], { decision: 'approve' })
      assert.equal(first.status, 200, JSON.stringify(first.json))
      assert.equal(first.json.approval.status, 'approved')
      assert.ok(first.json.approval.decided_by && first.json.approval.decided_at)
      assert.equal((await p(ids[0], { decision: 'approve' })).status, 200)
      assert.equal((await p(ids[0], { decision: 'reject', note: 'late' })).status, 409)
      assert.equal((await p(ids[1], { decision: 'reject' })).status, 400, 'reject without a note')
      const rej = await p(ids[1], { decision: 'reject', note: 'outreach-check' })
      assert.equal(rej.status, 200)
      assert.equal(rej.json.approval.status, 'rejected')
      const mine = await call('GET', O + '/approvals?status=rejected&since=' + encodeURIComponent(new Date(Date.now() - 600000).toISOString()), { bearer: KEY })
      assert.equal(mine.status, 200)
      assert.ok(mine.json.approvals.some((x) => x.id === ids[1]), 'the agent reads its own decided items')
    })
  }

  if (!SUPER) {
    skip('revoked agent key', 'SUPER_ADMIN_TOKEN not set')
    return
  }
  // Two agent types side by side: adding briefing never returns the outreach
  // account, and a briefing key gets only the briefing scopes. (Adds the
  // briefing service account if it is missing; the test key is revoked.)
  await check('Add agent: outreach and briefing are separate accounts with their own key scopes', async () => {
    const add = async (agent) => {
      const r = await call('POST', O + '/agents', { cookie: SUPER, body: { agent, reason: 'outreach-check agent types' } })
      assert.ok(r.status === 200 || r.status === 201, JSON.stringify(r.json))
      assert.equal(r.json.agent, agent)
      return r.json.user_id
    }
    const outreachId = await add('outreach')
    const briefingId = await add('briefing')
    assert.notEqual(briefingId, outreachId, 'briefing must not return the outreach account')
    assert.equal(await add('briefing'), briefingId, 'adding again returns the same briefing account')
    const list = await call('GET', O + '/agents', { cookie: SUPER })
    assert.equal(list.json.agents.find((x) => x.user_id === briefingId)?.agent, 'briefing')
    assert.equal(list.json.agents.find((x) => x.user_id === outreachId)?.agent, 'outreach')
    assert.deepEqual([...list.json.default_scopes.briefing].sort(), ['briefing:read', 'runs:write'])
    const made = await call('POST', O + '/agents/' + encodeURIComponent(briefingId) + '/keys', { cookie: SUPER, body: { label: 'outreach-check ' + tag, reason: 'outreach-check agent types' } })
    assert.equal(made.status, 201, JSON.stringify(made.json))
    try {
      assert.equal(made.json.agent_key.agent, 'briefing')
      assert.deepEqual([...made.json.agent_key.scopes].sort(), ['briefing:read', 'runs:write'])
      assert.equal((await call('GET', O + '/briefing', { bearer: made.json.key })).status, 200)
      assert.equal((await call('GET', O + '/mailboxes', { bearer: made.json.key })).status, 403, 'no outreach scope')
    } finally {
      await call('DELETE', O + '/agent-keys/' + encodeURIComponent(made.json.agent_key.id), { cookie: SUPER, body: { reason: 'outreach-check agent types' } })
    }
  })

  await check('a revoked key answers 401 on the next request', async () => {
    const list = await call('GET', O + '/agents', { cookie: SUPER })
    assert.equal(list.status, 200)
    const agent = list.json.agents.find((x) => x.agent === 'outreach')
    assert.ok(agent, 'add the outreach agent on the Team page first')
    const made = await call('POST', O + '/agents/' + encodeURIComponent(agent.user_id) + '/keys', { cookie: SUPER, body: { label: 'outreach-check ' + tag, scopes: ['mailboxes:read'], reason: 'outreach-check revoke test' } })
    assert.equal(made.status, 201, JSON.stringify(made.json))
    const key = made.json.key
    assert.equal((await call('GET', O + '/mailboxes', { bearer: key })).status, 200)
    assert.equal((await call('GET', O + '/check-duplicate?type=creator&email=a%40b.co', { bearer: key })).status, 403, 'outside its one scope')
    const rev = await call('DELETE', O + '/agent-keys/' + encodeURIComponent(made.json.agent_key.id), { cookie: SUPER, body: { reason: 'outreach-check revoke test' } })
    assert.equal(rev.status, 200, JSON.stringify(rev.json))
    assert.equal((await call('GET', O + '/mailboxes', { bearer: key })).status, 401)
  })
}

// YouTube refresh + retention safety rules (outreach_youtube_refresh_migration.sql):
// pure rules from src/lib/outreach/youtube.ts.
async function youtubeRefreshChecks() {
  const yt = await import(tsUrl('src/lib/outreach/youtube.ts'))
  console.log('\nYouTube refresh / retention rules (pure)\n')

  await check('channel URLs: handle, /channel/UC id, /user; /c/ custom and other hosts are not resolvable', () => {
    assert.deepEqual(yt.parseYouTubeChannel('https://www.youtube.com/@Fireship'), { kind: 'handle', value: '@Fireship' })
    assert.deepEqual(yt.parseYouTubeChannel('youtube.com/@fireship/videos'), { kind: 'handle', value: '@fireship' })
    assert.deepEqual(yt.parseYouTubeChannel('https://m.youtube.com/channel/UCsBjURrPoezykLs9EqgamOA'), { kind: 'id', value: 'UCsBjURrPoezykLs9EqgamOA' })
    assert.deepEqual(yt.parseYouTubeChannel('https://youtube.com/user/marquesbrownlee'), { kind: 'user', value: 'marquesbrownlee' })
    assert.equal(yt.parseYouTubeChannel('https://youtube.com/c/SomeName'), null)
    assert.equal(yt.parseYouTubeChannel('https://youtube.com/channel/notanid'), null)
    assert.equal(yt.parseYouTubeChannel('https://evil.example/@x'), null)
    assert.equal(yt.parseYouTubeChannel(null), null)
  })

  await check('video URLs: watch, youtu.be, shorts; junk ids refused', () => {
    assert.equal(yt.parseYouTubeVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1'), 'dQw4w9WgXcQ')
    assert.equal(yt.parseYouTubeVideoId('youtu.be/dQw4w9WgXcQ'), 'dQw4w9WgXcQ')
    assert.equal(yt.parseYouTubeVideoId('https://youtube.com/shorts/dQw4w9WgXcQ'), 'dQw4w9WgXcQ')
    assert.equal(yt.parseYouTubeVideoId('https://youtube.com/watch?v=short'), null)
    assert.equal(yt.parseYouTubeVideoId('https://vimeo.com/123'), null)
  })

  await check('ISO durations', () => {
    assert.equal(yt.parseIsoDuration('PT1H2M3S'), 3723)
    assert.equal(yt.parseIsoDuration('PT45S'), 45)
    assert.equal(yt.parseIsoDuration('P1DT1M'), 86460)
    assert.equal(yt.parseIsoDuration('nope'), null)
  })

  await check('API errors: quota and key stop the run; anything else is a plain error; none is "not found"', () => {
    assert.equal(yt.classifyYouTubeError(403, 'quotaExceeded'), 'quota')
    assert.equal(yt.classifyYouTubeError(403, 'rateLimitExceeded'), 'quota')
    assert.equal(yt.classifyYouTubeError(400, 'keyInvalid'), 'key')
    assert.equal(yt.classifyYouTubeError(400, 'badRequest'), 'key')
    assert.equal(yt.classifyYouTubeError(403, 'accessNotConfigured'), 'key')
    assert.equal(yt.classifyYouTubeError(500, 'backendError'), 'error')
    assert.equal(yt.classifyYouTubeError(404, 'playlistNotFound'), 'error')
    assert.equal(yt.classifyYouTubeError(0, 'timeout'), 'error')
  })

  const now = new Date('2026-12-13T10:00:00Z')
  const day = (d) => new Date(now.getTime() - d * 86_400_000).toISOString()
  await check('YouTube values are shown raw: latest 10 videos as returned, last upload date, nothing calculated', () => {
    const videos = [
      ...Array.from({ length: 12 }, (_, i) => ({ id: `v${i}`, title: `t${i}`, published_at: day(i * 3 + 1), duration_s: 600, views: (i + 1) * 1000, likes: 50, comments: 10 })),
      { id: 's1', title: 'short', published_at: day(0), duration_s: 40, views: 1_000_000, likes: 1, comments: null },
    ]
    const shown = yt.ytShown({ videos, subscribers: 100_000, fetched_at: day(0) })
    assert.equal(shown.videos.length, 10)
    assert.equal(shown.videos[0].id, 's1', 'newest first, Shorts included: no filtering by length')
    assert.equal(shown.videos[0].comments, null, 'a value YouTube hides stays empty')
    assert.equal(shown.last_upload_at, day(0))
    assert.equal(shown.subscribers, 100_000)
    assert.deepEqual(Object.keys(shown).sort(), ['fetched_at', 'last_upload_at', 'subscribers', 'videos'], 'no median, average, ratio or engagement')
    assert.deepEqual(Object.keys(shown.videos[0]).sort(), ['comments', 'id', 'likes', 'published_at', 'title', 'views'])
    assert.equal(yt.ytShown(null), null)
    assert.equal(typeof yt.ytMetrics, 'undefined', 'ytMetrics is gone')
  })

  await check('field sources: typed = manual, tagged = youtube_api, the rest = web', () => {
    const row = {
      lead_id: 'C-1', name: 'Chan', profile_url: 'https://youtube.com/@c', email: 'a@b.co', notes: 'typed', status: 'contacted',
      country: 'India', subscribers: 5000, sponsor_brands: 'X', website: 'https://c.co',
      extra: { tags: 'keep', recent_video_titles: 'a|b', batch: '' }, field_sources: {}, yt_fetched_at: day(3),
    }
    const sources = {
      name: { src: 'youtube_api', at: day(3) }, profile_url: { src: 'youtube_api', at: day(3) }, country: { src: 'youtube_api', at: day(3) },
      subscribers: { src: 'youtube_api', at: day(3) }, sponsor_brands: { src: 'youtube_api', at: day(3) },
      'extra.recent_video_titles': { src: 'youtube_api', at: day(3) },
    }
    const s = yt.resolveFieldSources(row, sources, ['country', 'notes'])
    assert.equal(s.name, 'youtube_api')
    assert.equal(s.country, 'manual', 'a typed value is manual whatever its tag says')
    assert.equal(s.notes, 'manual')
    assert.equal(s.email, 'web')
    assert.equal(s.website, 'web')
    assert.equal(s['extra.recent_video_titles'], 'youtube_api')
    assert.equal(s['extra.tags'], 'web')
    assert.equal(s['extra.batch'], undefined, 'empty values have no source')
    assert.equal(s.status, undefined, 'workflow columns are not fields')
    assert.equal(s.field_sources, undefined)
  })

  await check('finder import tags: only the YouTube fields with a value', () => {
    const t = yt.tagYouTubeFields('creator', { name: 'N', email: 'e@x.co', subscribers: 0, country: '', extra: { recent_video_titles: 'a', batch: 'b' } }, 'T')
    assert.deepEqual(Object.keys(t).sort(), ['extra.recent_video_titles', 'name', 'subscribers'])
    assert.deepEqual(t.name, { src: 'youtube_api', at: 'T' })
    assert.ok(yt.tagYouTubeFields('creator', { country: 'US' }, 'T').country, 'an ISO code is the channel country from the API')
    assert.equal(yt.tagYouTubeFields('creator', { country: 'Unknown (searched USA)' }, 'T').country, undefined, 'the search region is web')
    assert.equal(yt.tagYouTubeFields('creator', { country: 'Unknown (via GregsGadgets)' }, 'T').country, undefined)
    const b = yt.tagYouTubeFields('brand', { company: 'Co', why_them: 'sponsors', extra: { evidence: 'e', batch: 'W24' } }, 'T')
    assert.deepEqual(Object.keys(b).sort(), ['extra.evidence', 'why_them'])
  })

  await check('30-day clear: only youtube_api fields, never typed, never the channel / video URL, grace from the rules start', () => {
    const sources = {
      name: { src: 'youtube_api', at: day(31) }, profile_url: { src: 'youtube_api', at: day(90) },
      subscribers: { src: 'youtube_api', at: day(29) }, sponsor_brands: { src: 'youtube_api', at: day(45) },
      country: { src: 'youtube_api', at: day(60) }, 'extra.evidence': { src: 'youtube_api', at: day(31) },
      'extra.example_video_url': { src: 'youtube_api', at: day(90) }, website: { src: 'web', at: day(90) },
    }
    assert.deepEqual(yt.ytFieldsToClear(sources, ['country'], now), ['extra.evidence', 'name', 'sponsor_brands'])
    assert.deepEqual(yt.ytFieldsToClear(sources, [], now, new Date(now.getTime() - 10 * 86_400_000)), [], 'existing data gets 30 days from the rules start')
    assert.deepEqual(yt.ytFieldsToClear(sources, [], now, new Date(now.getTime() - 32 * 86_400_000)), ['country', 'extra.evidence', 'name', 'sponsor_brands'])
    assert.deepEqual(yt.ytFieldsToClear({}, [], now), [])
    assert.deepEqual(yt.ytFieldsToClear({ name: { src: 'youtube_api', at: null } }, [], now), ['name'], 'a tag with no time counts as old')
    assert.ok(!yt.YT_REFETCHED_FIELDS.creator.includes('sponsor_brands'), 'sponsor_brands is never re-fetched: it clears at 30 days')
    assert.ok(yt.YT_REFETCHED_FIELDS.creator.includes('does_sponsorships'), 'does_sponsorships is re-derived from the refreshed videos')
  })

  await check('refresh failing at 25 days; the rules start gives existing data its 25 days', () => {
    assert.equal(yt.ytFailingCutoff(now).toISOString(), new Date(now.getTime() - 25 * 86_400_000).toISOString())
    assert.equal(yt.ytFailingCutoff(now, new Date(now.getTime() - 5 * 86_400_000)), null)
    assert.ok(yt.ytFailingCutoff(now, new Date(now.getTime() - 26 * 86_400_000)) instanceof Date)
  })

  await check('a brand with nothing to look up is not due again until its example video link is added or changed', () => {
    const yesterday = yt.karachiDay(new Date(now.getTime() - 86_400_000))
    const st = (o = {}) => ({ target_id: null, last_ok_at: null, last_checked_on: yesterday, not_found_days: 0, last_error: null, cleared_reason: null, ...o })
    const old = new Date(now.getTime() - 40 * 86_400_000).toISOString()
    const brand = (url, state) => ({ lead_type: 'brand', url, yt_refreshed_at: old, state })
    const none = st({ last_error: yt.YT_NOTHING_TO_LOOK_UP })
    assert.equal(yt.ytIsDue(brand(null, none), now), false, 'no link: not due')
    assert.equal(yt.ytIsDue(brand('https://example.com/not-a-video', none), now), false, 'a link with no video id: not due')
    assert.equal(yt.ytIsDue(brand('https://youtu.be/dQw4w9WgXcQ', none), now), true, 'a video link added: due')
    assert.equal(yt.ytIsDue(brand(null, undefined), now), true, 'never checked: due (once, to record it)')
    assert.equal(yt.ytIsDue(brand(null, st({ last_error: 'videos_failed' })), now), true, 'an API error is retried')
    assert.equal(yt.ytIsDue(brand(null, { ...none, last_checked_on: yt.karachiDay(now) }), now), false, 'checked today: tomorrow')
    assert.equal(yt.ytNothingToLookUp('brand', null, { ...none, target_id: 'dQw4w9WgXcQ' }), false, 'a stored video id is looked up')
    // Creators: unchanged. An unresolvable channel URL is still retried daily.
    const creator = (url, state) => ({ lead_type: 'creator', url, yt_refreshed_at: old, state })
    assert.equal(yt.ytNothingToLookUp('creator', null, none), false)
    assert.equal(yt.ytIsDue(creator('https://www.youtube.com/c/someone', st({ last_error: 'unresolvable_url' })), now), true)
    const recent = new Date(now.getTime() - 3 * 86_400_000).toISOString()
    assert.equal(yt.ytIsDue({ ...creator('https://www.youtube.com/@x', st({ last_ok_at: recent })), yt_refreshed_at: recent }, now), false, 'good refresh, under 14 days: not due')
    assert.equal(yt.ytIsDue(creator('https://www.youtube.com/@x', st({ last_ok_at: old })), now), true, 'last good refresh 14+ days ago: due')
    assert.equal(yt.ytIsDue(creator('https://www.youtube.com/@x', st({ not_found_days: 3, cleared_reason: 'not_found' })), now), false, 'cleared after 3 not-found days')
  })

  await check('does_sponsorships comes from YouTube\'s paid-promotion flag only, never from description text', () => {
    assert.equal(typeof yt.hasSponsorSignal, 'undefined')
    const src = readFileSync(path.join(REPO_ROOT, 'src', 'lib', 'outreach', 'youtube-refresh.ts'), 'utf8')
    assert.ok(!/description/i.test(src.replace(/\/\/.*$/gm, '')), 'the refresh never reads descriptions')
    assert.match(src, /does_sponsorships: byFlag/)
  })

  await check('derived metric keys are recognised, stripped from imports, ignored by the import mapping and left out of exports', () => {
    for (const k of ['avg_views_last10', 'median_views_last10', 'engagement_last10', 'uploads_last_30d', 'uploads_last_30_days', 'days_since_last_upload', 'views_to_subs', 'views_to_subs_pct']) {
      assert.equal(yt.isDerivedMetricKey(k), true, k)
    }
    for (const k of ['recent_video_titles', 'batch', 'tags', 'date_found']) {assert.equal(yt.isDerivedMetricKey(k), false, k)}
    const m = rules.defaultMapping('creator', ['channel_name', 'avg_views', 'engagement', 'uploads_last_30d', 'views_to_subs', 'subscribers'])
    assert.equal(m.avg_views, '')
    assert.equal(m.engagement, '')
    assert.equal(m.uploads_last_30d, '')
    assert.equal(m.subscribers, 'subscribers')
    assert.ok(!rules.CREATOR_IMPORT_FIELDS.includes('avg_views'))
    assert.equal(rules.IGNORED_COLUMNS.views_to_subs, 'Calculated from YouTube data, never stored')
    const exp = readFileSync(path.join(REPO_ROOT, 'src', 'app', 'api', 'admin', 'outreach', 'leads', '[type]', 'export', 'route.ts'), 'utf8')
    assert.match(exp, /filter\(\(k\) => !isDerivedMetricKey\(k\)\)/)
    assert.ok(exp.includes("'median_views_creator_provided'"))
  })

  await check('derived cleanup migration refuses without the confirm flag and a fresh backup, logs counts', () => {
    const sql = readFileSync(path.join(REPO_ROOT, 'supabase', 'outreach_youtube_derived_cleanup_migration.sql'), 'utf8')
    assert.match(sql, /outreach\.confirm_derived_cleanup/)
    assert.match(sql, /retention_backup_creators_at/)
    assert.match(sql, /outreach_retention_log/)
    assert.match(sql, /DROP VIEW IF EXISTS outreach_creators_v/)
  })

  await check('creator imports drop stored scores, keep raw counts and other extras', () => {
    const s = yt.stripStoredScores({ name: 'x', subscribers: 10, avg_views: 5, engagement_pct: 1, extra: { views_to_subs_pct: 1, views_to_subs: 2, avg_views_last10: 2, uploads_last_30_days: 3, uploads_last_30d: 3, days_since_last_upload: 4, recent_video_titles: 'a', batch: 'b' } })
    assert.deepEqual(s, { name: 'x', subscribers: 10, extra: { recent_video_titles: 'a', batch: 'b' } })
  })

  await check('countries: API codes map to the CRM names; Karachi day rolls at 19:00 UTC', () => {
    assert.equal(yt.countryFromCode('us'), 'US', 'a refresh stores the code, never the name')
    assert.equal(yt.countryFromCode('PK'), 'PK')
    assert.equal(yt.countryFromCode('FR'), 'FR')
    assert.equal(yt.countryFromCode('United States'), null)
    assert.equal(yt.countryFromCode(''), null)
    assert.equal(yt.karachiDay(new Date('2026-12-13T18:59:00Z')), '2026-12-13')
    assert.equal(yt.karachiDay(new Date('2026-12-13T19:00:00Z')), '2026-12-14')
  })

  await check('schema 20: hard deletes carry over (oldest 100 a run, no pause); only 12-month soft deletes pause, and a pause holds back only those', () => {
    const sql = readFileSync(path.join(REPO_ROOT, 'supabase', 'outreach_retention_backlog_migration.sql'), 'utf8').replace(/\r\n/g, '\n')
    assert.ok(sql.includes('SELECT 20 $fn$'), 'schema version 20')
    assert.match(sql, /CREATE TEMP TABLE _ret_hard ON COMMIT DROP AS\n  SELECT \* FROM _ret_hard_all WHERE NOT protected\n  ORDER BY deleted_at, id\n  LIMIT p_max_delete;/, 'oldest 100 hard deletes in every mode')
    assert.ok(!/hard deletes \(limit/.test(sql), 'no pause reason for hard deletes')
    assert.ok(sql.includes("format('%s soft deletes at 12 months (limit %s)'"), 'the 12-month soft delete pause stays')
    assert.match(sql, /IF v_paused THEN\n    DELETE FROM _ret_soft;\n  END IF;/, 'a pause empties the soft deletes only')
    assert.ok(!/IF v_paused THEN\s+RETURN/.test(sql), 'no early return: clears and hard deletes run during a pause')
    assert.match(sql, /CREATE TEMP TABLE _ret_clear ON COMMIT DROP AS[\s\S]*?LIMIT p_max_clear;/, 'clears: up to 1,000, oldest first')
    assert.ok(!sql.includes('$$'), 'function bodies use $fn$ quotes')
  })

  await check('retention at 24 months: both functions replaced, only the interval changed, DNC untouched', () => {
    const read = (f) => readFileSync(path.join(REPO_ROOT, 'supabase', f), 'utf8').replace(/\r\n/g, '\n')
    const sql = read('outreach_retention_24_months_migration.sql')
    const old = read('outreach_retention_backlog_migration.sql')
    assert.ok(!sql.includes("interval '12 months'"), 'no 12-month cutoff left')
    assert.equal((sql.match(/interval '24 months'/g) || []).length, 7, 'retention + six due-soon bounds')
    assert.ok(!/outreach_schema_version\(\) RETURNS/.test(sql), 'schema version unchanged')
    assert.ok(!/(DELETE FROM|UPDATE|INSERT INTO) outreach_dnc/.test(sql), 'do-not-contact entries are never touched')
    const body = (t) => t.slice(t.indexOf('CREATE OR REPLACE FUNCTION outreach_retention('), t.indexOf('$fn$;', t.indexOf('CREATE OR REPLACE FUNCTION outreach_retention(')))
    const norm = (t) => body(t).replace(/24 months|12 months|24_months|12_months/g, 'N')
    assert.equal(norm(sql), norm(old), 'the rest of outreach_retention() is the latest copy')
  })

  await check('caps and thresholds match the safety rules', () => {
    assert.equal(yt.RETENTION_MAX_CLEAR, 1000, 'clears never pause: oldest first, up to 1,000 a run')
    assert.equal(yt.YT_QUOTA_PER_DAY, 2000, 'all runs of a day share 2,000 units')
    assert.equal(yt.ytRunBudget(0), 2000)
    assert.equal(yt.ytRunBudget(1800), 200, 'never past the daily cap')
    assert.equal(yt.ytRunBudget(2500), 0)
    assert.equal(yt.ytRunBudget(100, 500), 500, 'the per-run cap when lower')
    assert.equal(yt.karachiDayStartUtc(new Date('2026-12-13T18:59:00Z')).toISOString(), '2026-12-12T19:00:00.000Z', 'before Karachi midnight')
    assert.equal(yt.karachiDayStartUtc(new Date('2026-12-13T19:00:00Z')).toISOString(), '2026-12-13T19:00:00.000Z', 'Karachi midnight')
    assert.deepEqual(yt.ytRefreshEta(451, 4.32, 50), { runs: 10, days: 1 })
    assert.deepEqual(yt.ytRefreshEta(0, 4.32, 50), { runs: 0, days: 0 })
    assert.equal(yt.RETENTION_MAX_DELETE, 100)
    assert.equal(yt.YT_NOT_FOUND_DAYS_TO_CLEAR, 3)
    assert.equal(yt.YT_CLEAR_AFTER_DAYS, 30)
    assert.equal(yt.YT_FAILING_AFTER_DAYS, 25)
    assert.ok(yt.YT_REFRESH_AFTER_DAYS < yt.YT_FAILING_AFTER_DAYS && yt.YT_FAILING_AFTER_DAYS < yt.YT_CLEAR_AFTER_DAYS, 'refresh, then the alert, then the clear')
  })
}

// Retention never changes manual data (outreach_youtube_refresh_migration.sql).
// Runs the real SQL on outreach-check leads only (POST /retention action
// 'test', refused for any other lead): 3 simulated not-found days clear the
// YouTube fields; 400 days later the leads are soft-deleted. Email, notes,
// status, owner, list, tags, a typed field, Creator Database, rates, the
// partner link and the brand contact must come out unchanged.
// Needs SUPER_ADMIN_TOKEN. WRITES DATA: test leads and a partner (deleted after).
async function retentionSafetyHttpChecks() {
  const fileEnv = { ...loadEnvFile(path.join(REPO_ROOT, '.env.local')), ...loadEnvFile(path.join(REPO_ROOT, '.env.test.local')) }
  const getEnv = (k) => process.env[k] ?? fileEnv[k] ?? ''
  const BASE_URL = getEnv('BASE_URL') || 'http://localhost:3000'
  console.log(`\nRetention safety HTTP checks against ${BASE_URL} (writes data)\n`)
  const SUPER = getEnv('SUPER_ADMIN_TOKEN')
  if (!SUPER) {skip('retention safety checks', 'SUPER_ADMIN_TOKEN not set in .env.test.local'); return}
  const sup = async (method, urlPath, body) => {
    const res = await fetch(`${BASE_URL}${urlPath}`, {
      method, headers: { Cookie: `auth_token=${SUPER}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    })
    let json = null
    try { json = await res.json() } catch { /* empty */ }
    return { status: res.status, json }
  }
  const ping = await sup('POST', '/api/admin/outreach/retention', { action: 'test', lead_ids: ['C-0'] }).catch(() => null)
  if (!ping) {skip('retention safety checks', `no server at ${BASE_URL}; start the dev server first`); return}
  if (ping.status === 409) {skip('retention safety checks', 'run supabase/outreach_youtube_refresh_migration.sql and outreach_field_sources_migration.sql first'); return}

  const tag = `ors${Date.now()}`
  const C = '/api/admin/outreach/leads/creators'
  const B = '/api/admin/outreach/leads/brands'
  const P = '/api/admin/outreach/partners'
  const DB = '/api/admin/outreach/database/creators'
  let creator = null
  let brand = null
  let partner = null
  let other = null
  let stale = null
  const cleared = (r) => ({ creators: r.json.retention.cleared.creators, brands: r.json.retention.cleared.brands })
  const soft = (r) => ({ creators: r.json.retention.soft_deleted.creators, brands: r.json.retention.soft_deleted.brands })
  let activePartner = null

  const snapshot = async () => {
    const [c, b, contacts, entry, mgr] = await Promise.all([
      sup('GET', `${C}/${creator}`), sup('GET', `${B}/${brand}`), sup('GET', `${B}/${brand}/contacts`),
      sup('GET', `${DB}/${creator}`), sup('GET', `${C}/${creator}/managers`),
    ])
    for (const r of [c, b, contacts, entry, mgr]) {assert.equal(r.status, 200, JSON.stringify(r.json))}
    const strip = (o, keys) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)))
    return {
      creator: c.json.lead, brand: b.json.lead,
      contacts: contacts.json.contacts.map((x) => strip(x, ['updated_at'])),
      entry: strip(entry.json.entry ?? {}, ['updated_at']),
      rates: entry.json.rates,
      managers: mgr.json.managers.map((m) => m.partner_id),
      creatorActivity: c.json.activity.filter((a) => a.action !== 'deleted' && a.action !== 'restored').length,
    }
  }
  const MANUAL_CREATOR = ['email', 'notes', 'status', 'owner_user_id', 'list', 'source', 'country', 'instagram', 'x', 'linkedin', 'website', 'mailbox_id', 'channel', 'date_contacted', 'follow_up_date']
  const MANUAL_BRAND = ['company', 'website', 'domain', 'email', 'contact_name', 'role', 'notes', 'status', 'owner_user_id', 'list', 'product', 'team_size']

  try {
    await check('setup: creator with typed, manual and YouTube fields, Database entry with a rate, a partner link; brand with a contact', async () => {
      const c = await sup('POST', C, {
        name: `${tag} Chan`, profile_url: `https://www.youtube.com/@${tag}`, platform: 'YouTube', subscribers: 12345, avg_views: 999,
        engagement_pct: 3.3, sponsor_brands: 'Acme', email: `${tag}@outreach-check.invalid`, instagram: `https://instagram.com/${tag}`,
        notes: 'typed by a person', country: 'India', source: 'outreach-check', extra: { tags: 'keep-me', views_to_subs_pct: 4.2 },
      })
      assert.equal(c.status, 201, JSON.stringify(c.json))
      creator = c.json.lead.lead_id
      // A person types the country: it must survive the clear.
      assert.equal((await sup('PATCH', `${C}/${creator}`, { country: 'Pakistan' })).status, 200)
      assert.equal((await sup('POST', DB, { lead_id: creator })).status, 201)
      assert.equal((await sup('PATCH', `${DB}/${creator}`, { availability: 'limited', tags: [tag] })).status, 200)
      assert.equal((await sup('POST', `${DB}/${creator}/rates`, { platform: 'youtube', format: 'dedicated_video', price: 1500 })).status, 201)
      const p = await sup('POST', P, { name: `${tag} Agency`, type: 'agency', email: `team@${tag}-agency.example`, source: 'outreach-check' })
      assert.equal(p.status, 201, JSON.stringify(p.json))
      partner = p.json.partner.partner_id
      assert.equal((await sup('POST', `${P}/${partner}/creators`, { lead_id: creator, link: true })).status, 200)
      const b = await sup('POST', B, {
        company: `${tag} Brand`, domain: `${tag}-brand.example`, why_them: 'sponsors AI creators', contact_name: 'Ann Lee', role: 'CMO',
        email: `ann@${tag}-brand.example`, notes: 'brand notes', source: 'outreach-check',
        extra: { example_video_url: 'https://youtu.be/dQw4w9WgXcQ', evidence: 'sponsor segment', batch: 'W24' },
      })
      assert.equal(b.status, 201, JSON.stringify(b.json))
      brand = b.json.lead.lead_id
      const o = await sup('POST', C, { name: `${tag} Other`, profile_url: `https://www.youtube.com/@${tag}other`, subscribers: 77, source: 'outreach-check' })
      assert.equal(o.status, 201)
      other = o.json.lead.lead_id
      const s = await sup('POST', C, {
        name: `${tag} Stale`, profile_url: `https://www.youtube.com/@${tag}stale`, subscribers: 4321, avg_views: 500, engagement_pct: 2.5,
        sponsor_brands: 'Finder Co', email: `${tag}s@outreach-check.invalid`, notes: 'stale notes', source: 'outreach-check',
        extra: { tags: 'keep-me-too', recent_video_titles: 'a|b' },
      })
      assert.equal(s.status, 201, JSON.stringify(s.json))
      stale = s.json.lead.lead_id
      // A person types sponsor_brands: the 30-day clear must keep it.
      assert.equal((await sup('PATCH', `${C}/${stale}`, { sponsor_brands: 'Typed Co' })).status, 200)
      // Tag the YouTube fields as a finder import would (these leads were added by hand).
      const t = await sup('POST', '/api/admin/outreach/retention', { action: 'test', lead_ids: [creator, brand, stale], tag_youtube: true })
      assert.equal(t.status, 200, JSON.stringify(t.json))
    })

    await check('field sources: typed = manual, finder API fields = youtube_api, the rest = web', async () => {
      const r = await sup('GET', `${C}/${creator}`)
      const fs1 = r.json.field_source
      assert.equal(fs1.name, 'youtube_api')
      assert.equal(fs1.subscribers, 'youtube_api')
      assert.equal(fs1.country, 'manual', 'the country a person typed')
      assert.equal(fs1.email, 'web')
      assert.equal(fs1.notes, 'web')
      assert.equal(fs1['extra.tags'], 'web')
      assert.equal(fs1['extra.views_to_subs_pct'], 'youtube_api')
      const s = await sup('GET', `${C}/${stale}`)
      assert.equal(s.json.field_source.sponsor_brands, 'manual')
    })

    if (!creator || !brand || !stale || !partner) {
      skip('retention safety checks after setup', 'setup failed (see above); the test data is deleted at the end of the run')
      return
    }

    await check('test runs are refused for leads that are not outreach-check test leads', async () => {
      const r = await sup('POST', '/api/admin/outreach/retention', { action: 'test', lead_ids: ['C-0001'], not_found_days: 3 })
      assert.equal(r.status, 403, JSON.stringify(r.json))
    })

    const before = await snapshot()

    await check('2 not-found days clear nothing; the same day again or an older day adds nothing', async () => {
      const r = await sup('POST', '/api/admin/outreach/retention', { action: 'test', lead_ids: [creator, brand], not_found_days: 2 })
      assert.equal(r.status, 200, JSON.stringify(r.json))
      assert.deepEqual(cleared(r), { creators: 0, brands: 0 })
      const again = await sup('POST', '/api/admin/outreach/retention', { action: 'test', lead_ids: [creator, brand], not_found_days: 3 })
      assert.equal(again.status, 200, JSON.stringify(again.json))
      assert.deepEqual(cleared(again), { creators: 0, brands: 0 }, 'today, yesterday and the day before were already counted or older')
      assert.equal((await sup('GET', `${C}/${creator}`)).json.lead.subscribers, 12345)
    })

    await check('a 3rd separate not-found day clears the YouTube fields, and only those', async () => {
      const r = await sup('POST', '/api/admin/outreach/retention', { action: 'test', lead_ids: [creator, brand], not_found_days: 1, now_offset_days: 1 })
      assert.equal(r.status, 200, JSON.stringify(r.json))
      assert.deepEqual(cleared(r), { creators: 1, brands: 1 })
      assert.equal(r.json.retention.cleared.not_found, 2)
      assert.deepEqual(soft(r), { creators: 0, brands: 0 })
      const after = await snapshot()
      const c = after.creator
      assert.deepEqual([c.name, c.profile_url, c.subscribers, c.avg_views, c.engagement_pct, c.sponsor_brands], [null, null, null, null, null, null])
      assert.ok(c.yt_cleared_at, 'yt_cleared_at set')
      assert.equal(c.extra.views_to_subs_pct, undefined)
      assert.equal(c.extra.tags, 'keep-me', 'a manual extra field stays')
      for (const f of MANUAL_CREATOR) {assert.deepEqual(c[f], before.creator[f], `creator ${f} unchanged`)}
      assert.equal(c.country, 'PK', 'the typed country stays (stored as the code)')
      assert.equal(after.brand.why_them, null)
      assert.equal(after.brand.extra.evidence, undefined)
      assert.equal(after.brand.extra.batch, 'W24')
      for (const f of MANUAL_BRAND) {assert.deepEqual(after.brand[f], before.brand[f], `brand ${f} unchanged`)}
      assert.deepEqual(after.contacts, before.contacts, 'brand contacts unchanged')
      assert.deepEqual(after.entry, before.entry, 'Creator Database entry unchanged')
      assert.deepEqual(after.rates, before.rates, 'rates unchanged')
      assert.deepEqual(after.managers, [partner], 'partner link unchanged')
      assert.equal(after.creatorActivity, before.creatorActivity, 'no contact history row added or removed')
      const other1 = await sup('GET', `${C}/${other}`)
      assert.equal(other1.json.lead.subscribers, 77, 'a lead outside the run is untouched')
    })

    await check('30 days without a good refresh: only untyped youtube_api fields cleared; channel URL, typed and web values kept', async () => {
      const b0 = (await sup('GET', `${C}/${stale}`)).json.lead
      const early = await sup('POST', '/api/admin/outreach/retention', { action: 'test', lead_ids: [stale], now_offset_days: 29 })
      assert.equal(early.status, 200, JSON.stringify(early.json))
      assert.deepEqual(cleared(early), { creators: 0, brands: 0 }, 'nothing at 29 days')
      const r = await sup('POST', '/api/admin/outreach/retention', { action: 'test', lead_ids: [stale], now_offset_days: 31 })
      assert.equal(r.status, 200, JSON.stringify(r.json))
      assert.deepEqual(cleared(r), { creators: 1, brands: 0 })
      assert.equal(r.json.retention.cleared.stale_30_days, 1)
      assert.deepEqual(soft(r), { creators: 0, brands: 0 })
      const after = await sup('GET', `${C}/${stale}`)
      const c = after.json.lead
      assert.deepEqual([c.name, c.subscribers, c.avg_views, c.engagement_pct], [null, null, null, null])
      assert.equal(c.extra.recent_video_titles, undefined)
      assert.equal(c.profile_url, b0.profile_url, 'the channel URL stays for the next refresh')
      assert.equal(c.sponsor_brands, 'Typed Co', 'the typed value stays')
      assert.equal(c.email, b0.email)
      assert.equal(c.notes, 'stale notes')
      assert.equal(c.extra.tags, 'keep-me-too')
      assert.equal(c.status, b0.status)
      assert.equal(c.deleted_at, null, 'the lead itself stays')
      assert.equal(after.json.field_source.name, undefined, 'no value, no source')
      assert.equal(after.json.field_source.profile_url, 'youtube_api')
      const again = await sup('POST', '/api/admin/outreach/retention', { action: 'test', lead_ids: [stale], now_offset_days: 31 })
      assert.deepEqual(cleared(again), { creators: 0, brands: 0 }, 'nothing left to clear')
    })

    await check('24 months without contact: soft delete only (restorable); manual data still unchanged', async () => {
      const early = await sup('POST', '/api/admin/outreach/retention', { action: 'test', lead_ids: [creator, brand], now_offset_days: 400 })
      assert.equal(early.status, 200, JSON.stringify(early.json))
      assert.deepEqual(soft(early), { creators: 0, brands: 0 }, 'kept at 13 months')
      const r = await sup('POST', '/api/admin/outreach/retention', { action: 'test', lead_ids: [creator, brand], now_offset_days: 760 })
      assert.equal(r.status, 200, JSON.stringify(r.json))
      assert.deepEqual(soft(r), { creators: 1, brands: 1 })
      assert.equal(r.json.retention.soft_deleted.partners, 0, 'partners are only in a run that names them')
      assert.equal(r.json.retention.hard_delete_total, 0, 'nothing hard-deleted in the same run')
      assert.ok((await sup('GET', `${C}/${creator}`)).json.lead.deleted_at, 'creator soft-deleted')
      assert.ok((await sup('GET', `${B}/${brand}`)).json.lead.deleted_at, 'brand soft-deleted')
      // Restorable, and nothing a person entered changed (the Database
      // entry only answers for a lead that is not deleted).
      assert.equal((await sup('POST', `${C}/restore`, { lead_ids: [creator] })).status, 200)
      assert.equal((await sup('POST', `${B}/restore`, { lead_ids: [brand] })).status, 200)
      const after = await snapshot()
      assert.equal(after.creator.deleted_at, null)
      for (const f of MANUAL_CREATOR) {assert.deepEqual(after.creator[f], before.creator[f], `creator ${f} unchanged`)}
      for (const f of MANUAL_BRAND) {assert.deepEqual(after.brand[f], before.brand[f], `brand ${f} unchanged`)}
      assert.deepEqual(after.contacts, before.contacts)
      assert.deepEqual(after.rates, before.rates)
      assert.deepEqual(after.managers, [partner])
    })

    await check('a soft-deleted creator with a Database entry is kept for review, never hard-deleted', async () => {
      assert.equal((await sup('POST', `${C}/delete`, { lead_ids: [creator] })).status, 200)
      const r = await sup('POST', '/api/admin/outreach/retention', { action: 'test', lead_ids: [creator], now_offset_days: 45 })
      assert.equal(r.status, 200, JSON.stringify(r.json))
      assert.equal(r.json.retention.hard_deleted.creators, 0)
      assert.equal(r.json.retention.kept_needs_review.creators_in_database, 1)
      assert.equal((await sup('GET', `${C}/${creator}`)).status, 200, 'still there')
      assert.equal((await sup('POST', `${C}/restore`, { lead_ids: [creator] })).status, 200)
      assert.deepEqual((await sup('GET', `${DB}/${creator}`)).json.rates, before.rates, 'rates kept')
    })

    await check('partners: 24 months without contact = soft delete, except active or paused', async () => {
      const a = await sup('POST', P, { name: `${tag} Active`, type: 'connector', email: `${tag}@active-partner.example`, source: 'outreach-check' })
      assert.equal(a.status, 201, JSON.stringify(a.json))
      activePartner = a.json.partner.partner_id
      const st = await sup('POST', `${P}/${activePartner}/actions`, { action: 'status', status: 'active' })
      assert.equal(st.status, 200, JSON.stringify(st.json))
      const r = await sup('POST', '/api/admin/outreach/retention', { action: 'test', lead_ids: [partner, activePartner], now_offset_days: 760 })
      assert.equal(r.status, 200, JSON.stringify(r.json))
      assert.equal(r.json.retention.soft_deleted.partners, 1)
      assert.equal(r.json.retention.hard_deleted.partners, 0, 'nothing hard-deleted in the same run')
      const gone = await sup('GET', `${P}/${partner}`)
      assert.ok(gone.status === 404 || gone.json?.partner?.deleted_at, 'the inactive partner is soft-deleted')
      const kept = await sup('GET', `${P}/${activePartner}`)
      assert.equal(kept.status, 200)
      assert.equal(kept.json.partner.deleted_at, null, 'an active partner stays')
      assert.equal((await sup('POST', `${P}/${partner}/restore`, { reason: 'outreach-check' })).status, 200, 'restorable')
    })
  } finally {
    // Test rows: soft-deleted (retention removes the creators later; the
    // brand is purged now), the partner deleted.
    if (creator || other || stale) {await sup('POST', `${C}/delete`, { lead_ids: [creator, other, stale].filter(Boolean) })}
    if (brand) {
      await sup('POST', `${B}/delete`, { lead_ids: [brand] })
      await sup('POST', `${B}/purge`, { lead_ids: [brand], commit: true })
    }
    if (partner) {await sup('DELETE', `${P}/${partner}`, { reason: 'outreach-check cleanup' })}
    if (activePartner) {await sup('DELETE', `${P}/${activePartner}`, { reason: 'outreach-check cleanup' })}
  }
}

// ─── Brand contacts export / import (schema 21) ──────────────────────────────

async function brandContactsChecks() {
  console.log('\nBrand contacts import checks\n')

  await check('guessRoleTag: partnerships first, then decision maker, then marketing', () => {
    assert.equal(rules.guessRoleTag('Influencer Marketing Manager'), 'partnerships')
    assert.equal(rules.guessRoleTag('Head of Creator Partnerships'), 'partnerships')
    assert.equal(rules.guessRoleTag('Affiliate Lead'), 'partnerships')
    assert.equal(rules.guessRoleTag('CEO & Co-Founder'), 'decision_maker')
    assert.equal(rules.guessRoleTag('Managing Director'), 'decision_maker')
    assert.equal(rules.guessRoleTag('MD'), 'decision_maker')
    assert.equal(rules.guessRoleTag('Chief Revenue Officer'), 'decision_maker')
    assert.equal(rules.guessRoleTag('VP Growth'), 'marketing')
    assert.equal(rules.guessRoleTag('Demand Gen Manager'), 'marketing')
    assert.equal(rules.guessRoleTag('Content Lead'), 'marketing')
    assert.equal(rules.guessRoleTag('CMO'), 'marketing')
    assert.equal(rules.guessRoleTag('Software Engineer'), 'unknown')
    assert.equal(rules.guessRoleTag('Mdm'), 'unknown', 'whole words only')
    assert.equal(rules.guessRoleTag(''), 'unknown')
    assert.equal(rules.guessRoleTag(null), 'unknown')
  })

  await check('roleTagFromCell: stored value or its label, else null', () => {
    assert.equal(rules.roleTagFromCell('decision_maker'), 'decision_maker')
    assert.equal(rules.roleTagFromCell('Decision maker'), 'decision_maker')
    assert.equal(rules.roleTagFromCell(' PARTNERSHIPS '), 'partnerships')
    assert.equal(rules.roleTagFromCell(rules.CONTACT_ROLE_TAG_LABELS.marketing), 'marketing')
    assert.equal(rules.roleTagFromCell('unknown'), 'unknown')
    assert.equal(rules.roleTagFromCell(''), null)
    assert.equal(rules.roleTagFromCell('boss'), null)
  })

  await check('isBrandContactsHeaders: the export columns; never mistaken for Apollo', () => {
    const H = [...rules.BRAND_CONTACT_COLUMNS]
    assert.equal(rules.isBrandContactsHeaders(H), true)
    assert.equal(rules.isBrandContactsHeaders(H.map((h) => h.toUpperCase().replace('_', ' '))), true)
    assert.equal(rules.isApolloHeaders(H), false)
    assert.equal(rules.isBrandContactsHeaders(['Company Name', 'Website', 'First Name', 'Last Name', 'Title', 'Email', 'Linkedin']), false)
    assert.equal(rules.isBrandContactsHeaders(['brand_id', 'contact_id', 'email']), false, 'role_tag needed too')
  })

  await check('cleanBrandContactRow: role from the cell, else guessed; errors per row', () => {
    const a = rules.cleanBrandContactRow({ brand_id: 'B-0001', title: 'Head of Partnerships', email: ' Bob@Example.com ', role_tag: '' }, 2)
    assert.deepEqual(a.errors, [])
    assert.equal(a.row.role_tag, 'partnerships')
    assert.equal(a.row.role_guessed, true)
    const b = rules.cleanBrandContactRow({ brand_id: 'B-0001', title: 'CEO', role_tag: 'Marketing' }, 3)
    assert.equal(b.row.role_tag, 'marketing', 'the file wins over the title')
    assert.equal(b.row.role_guessed, false)
    const c = rules.cleanBrandContactRow({ brand_id: 'B-0001', title: 'CEO', role_tag: 'unknown' }, 4)
    assert.equal(c.row.role_tag, 'decision_maker', 'unknown in the file is filled from the title')
    assert.equal(c.row.role_guessed, true)
    const d = rules.cleanBrandContactRow({ domain: 'https://www.Acme.io/about' }, 5)
    assert.deepEqual(d.errors, [])
    assert.equal(d.row.domain, 'acme.io')
    assert.equal(d.row.role_tag, null)
    assert.ok(rules.cleanBrandContactRow({ title: 'CEO' }, 6).errors.some((e) => e.includes('brand_id or domain')))
    assert.ok(rules.cleanBrandContactRow({ brand_id: 'B-1', role_tag: 'boss' }, 7).errors.some((e) => e.startsWith('role_tag')))
    assert.ok(rules.cleanBrandContactRow({ brand_id: 'B-1', email: 'not-an-email' }, 8).errors.length > 0)
  })

  await check('parseBrandContactRows: by header, blank lines skipped, row numbers from the file', () => {
    const H = ['Brand ID', 'Company', 'domain', 'contact_id', 'first_name', 'last_name', 'title', 'email', 'linkedin', 'role_tag', 'contact_status', 'note']
    const out = rules.parseBrandContactRows(H, [
      ['B-0001', 'Acme', 'acme.io', '', 'Ann', 'Lee', 'CMO', 'ann@acme.io', '', '', '', 'x'],
      ['', '', '', '', '', '', '', '', '', '', '', ''],
      ['B-0002', '', '', '', '', '', '', 'bad', '', '', '', ''],
    ])
    assert.equal(out.rows.length, 1)
    assert.equal(out.rows[0].row, 2)
    assert.equal(out.rows[0].role_tag, 'marketing')
    assert.deepEqual(out.invalid.map((x) => x.row), [4])
  })

  await check('groupBrandContactBatches: every row of one brand in the same batch', () => {
    const rows = []
    for (let i = 0; i < 450; i++) {rows.push({ row: i + 2, brand_id: `B-${String(i % 150).padStart(4, '0')}`, domain: null })}
    rows.push({ row: 999, brand_id: null, domain: 'solo.example' }, { row: 1000, brand_id: null, domain: 'solo.example' })
    const batches = rules.groupBrandContactBatches(rows, 200)
    assert.ok(batches.every((b) => b.length <= 200))
    assert.equal(batches.flat().length, rows.length)
    const where = new Map()
    batches.forEach((b, i) => b.forEach((r) => {
      const k = r.brand_id ?? r.domain
      assert.ok(!where.has(k) || where.get(k) === i, `${k} split across batches`)
      where.set(k, i)
    }))
    const big = rules.groupBrandContactBatches(Array.from({ length: 250 }, (_, i) => ({ row: i, brand_id: 'B-1', domain: null })), 200)
    assert.equal(big.length, 1, 'a brand bigger than a batch stays whole')
  })

  await check('brandContactExportRows: one row per contact, one empty row for a brand without contacts', () => {
    const out = rules.brandContactExportRows(
      [{ lead_id: 'B-1', company: 'Acme', domain: null, website: 'https://www.acme.io' }, { lead_id: 'B-2', company: 'Empty', domain: 'empty.io' }],
      [
        { id: 'c1', lead_id: 'B-1', first_name: 'Ann', last_name: null, title: 'CMO', email: 'ann@acme.io', linkedin: null, role_tag: 'marketing', status: 'found' },
        { id: 'c2', lead_id: 'B-1', first_name: 'Bo', last_name: 'X', title: null, email: null, linkedin: 'https://linkedin.com/in/bo', status: 'contacted' },
      ],
    )
    assert.equal(out.length, 3)
    assert.deepEqual(Object.keys(out[0]), [...rules.BRAND_CONTACT_COLUMNS])
    assert.equal(out[0].domain, 'acme.io')
    assert.equal(out[1].role_tag, '', 'no role_tag before schema 14')
    assert.deepEqual([out[2].brand_id, out[2].contact_id, out[2].email], ['B-2', '', ''])
  })

  await check('mergeBrandContactsReports: counts add up, lists sorted by row', () => {
    const a = rules.emptyBrandContactsReport(false)
    a.counts.added = 1; a.added.push({ row: 9, brand_id: 'B-1', email: 'a@x.io', name: 'A', title: null, role_tag: 'unknown', role_guessed: false })
    a.counts.skipped = 1; a.skipped.push({ row: 7, reason: 'dnc' })
    const b = rules.emptyBrandContactsReport(false)
    b.counts.added = 1; b.added.push({ row: 3, brand_id: 'B-2', email: 'b@x.io', name: 'B', title: null, role_tag: 'unknown', role_guessed: false })
    b.over_limit.push({ brand_id: 'B-2', company: null, count: 4 })
    const m = rules.mergeBrandContactsReports([a, b], false)
    assert.equal(m.counts.added, 2)
    assert.equal(m.counts.skipped, 1)
    assert.deepEqual(m.added.map((x) => x.row), [3, 9])
    assert.equal(m.over_limit.length, 1)
    assert.match(rules.brandContactSkipText({ reason: 'used_by', detail: 'C-0001' }), /C-0001/)
    assert.match(rules.brandContactSkipText({ reason: 'brand_not_found', detail: 'B-9' }), /never created/)
  })
}

async function brandContactsHttpChecks() {
  const fileEnv = loadEnvFile(path.join(REPO_ROOT, '.env.test.local'))
  const getEnv = (k) => process.env[k] ?? fileEnv[k] ?? ''
  const BASE_URL = getEnv('BASE_URL') || 'http://localhost:3000'
  console.log(`\nBrand contacts import HTTP checks against ${BASE_URL} (writes data)\n`)
  const SUPER = getEnv('SUPER_ADMIN_TOKEN')
  if (!SUPER) {
    skip('brand contacts import checks', 'SUPER_ADMIN_TOKEN not set in .env.test.local')
    return
  }
  const as = (token) => async (method, urlPath, body) => {
    const res = await fetch(`${BASE_URL}${urlPath}`, {
      method, headers: { Cookie: `auth_token=${token}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    })
    const text = await res.text()
    let json = null
    try { json = JSON.parse(text) } catch { /* CSV */ }
    return { status: res.status, json, text, headers: res.headers }
  }
  const sup = as(SUPER)
  const IMP = '/api/admin/outreach/import/brand-contacts'
  const B = '/api/admin/outreach/leads/brands'
  const probe = await sup('POST', IMP, { rows: [{ brand_id: 'B-0000000' }], commit: false }).catch(() => null)
  if (!probe) {skip('brand contacts import checks', `no server at ${BASE_URL}; start the dev server first`); return}
  if (probe.status === 401 || probe.status === 403) {skip('brand contacts import checks', `SUPER_ADMIN_TOKEN was refused (${probe.status})`); return}
  if (probe.status === 409) {skip('brand contacts import checks', 'run supabase/outreach_brand_contacts_import_migration.sql first'); return}

  const tag = `obc${Date.now()}`
  const dom = (x) => `${tag}-${x}.example`
  let dncId = null
  const brand = {}
  const contacts = async (id) => (await sup('GET', `${B}/${id}/contacts`)).json?.contacts ?? []
  const makeBrand = async (call, key, extra = {}) => {
    const r = await call('POST', B, { company: `${tag} ${key}`, domain: dom(key), source: 'outreach-check', ...extra })
    assert.equal(r.status, 201, JSON.stringify(r.json))
    return r.json.lead.lead_id
  }

  try {
    brand.a = await makeBrand(sup, 'a', { contact_name: 'Ann Lee', role: 'Head of Things', email: `ann@${dom('a')}` })
    brand.b = await makeBrand(sup, 'b')
    brand.c = await makeBrand(sup, 'c', { contact_name: 'Cat Sun', email: `cat@${dom('c')}` })
    brand.d = await makeBrand(sup, 'd')
    const d = await sup('POST', '/api/admin/outreach/dnc', { key_type: 'domain', value: dom('dnc'), reason: 'other' })
    assert.equal(d.status, 201, JSON.stringify(d.json))
    dncId = d.json.entry.id
    const ann = (await contacts(brand.a))[0]
    const cat = (await contacts(brand.c))[0]
    assert.ok(ann && cat, 'primary contacts made by the brand add')

    const rows = [
      { row: 2, brand_id: brand.a, contact_id: ann.id, first_name: 'Anne', title: 'Influencer Partnerships Lead', role_tag: '' },
      { row: 3, domain: dom('b'), first_name: 'Bob', title: 'CEO', email: `bob@${dom('b')}` },
      { row: 4, brand_id: brand.b, first_name: 'Bob2', email: `BOB@${dom('b')}` },
      { row: 5, brand_id: brand.b, first_name: 'Cat', email: `cat@${dom('c')}` },
      { row: 6, brand_id: brand.b, first_name: 'Dee', email: `dee@${dom('dnc')}` },
      { row: 7, domain: dom('none'), first_name: 'Nobody', email: `nobody@${dom('none')}` },
      { row: 8, brand_id: brand.b, contact_id: cat.id, title: 'CMO' },
      { row: 9, brand_id: brand.b, first_name: 'NoKeys', title: 'CMO' },
      { row: 10, brand_id: brand.b, first_name: 'Mia', title: 'Marketing Manager', email: `mia@${dom('b')}` },
      { row: 11, brand_id: brand.b, first_name: 'Pat', title: 'Engineer', role_tag: 'Partnerships', linkedin: `linkedin.com/in/${tag}pat` },
      { row: 12, brand_id: brand.b, first_name: 'Eve', title: 'Engineer', email: `eve@${dom('b')}` },
      { row: 13, brand_id: brand.c, company: `${tag} c` },
      { row: 14, brand_id: brand.b, email: 'not-an-email' },
    ]
    const reasons = (rep) => Object.fromEntries(rep.skipped.map((s) => [s.row, s.reason]))

    await check('brand contacts import: preview reports every row and writes nothing', async () => {
      const r = await sup('POST', IMP, { source: `${tag}.csv`, rows, commit: false })
      assert.equal(r.status, 200, JSON.stringify(r.json))
      const rep = r.json.report
      assert.equal(rep.commit, false)
      assert.deepEqual(rep.added.map((x) => x.row), [3, 10, 11, 12])
      assert.deepEqual(rep.added.map((x) => [x.role_tag, x.role_guessed]), [['decision_maker', true], ['marketing', true], ['partnerships', false], ['unknown', false]])
      assert.deepEqual(rep.updated.map((x) => x.row), [2])
      assert.deepEqual(rep.updated[0].fields, { title: 'Influencer Partnerships Lead', role_tag: 'partnerships' })
      assert.deepEqual(rep.ignored.map((x) => [x.row, x.fields]), [[2, ['first_name']]])
      assert.deepEqual(reasons(rep), {
        4: 'repeated_in_file', 5: 'used_by', 6: 'dnc', 7: 'brand_not_found', 8: 'contact_other_brand', 9: 'needs_email_or_linkedin', 14: 'invalid',
      })
      assert.equal(rep.skipped.find((s) => s.row === 5).detail, brand.c)
      assert.equal(rep.counts.no_contact, 1, 'a brand-only row is not a skip')
      assert.deepEqual(rep.over_limit.map((x) => [x.brand_id, x.count]), [[brand.b, 4]])
      assert.equal((await contacts(brand.b)).length, 0, 'preview wrote nothing')
      assert.equal((await contacts(brand.a))[0].title, 'Head of Things')
    })

    await check('brand contacts import: commit adds, updates only title / LinkedIn / role, first contact primary', async () => {
      const r = await sup('POST', IMP, { source: `${tag}.csv`, rows, commit: true })
      assert.equal(r.status, 200, JSON.stringify(r.json))
      assert.deepEqual([r.json.report.counts.added, r.json.report.counts.updated], [4, 1])
      assert.deepEqual(r.json.not_imported, [])
      const bs = await contacts(brand.b)
      assert.equal(bs.length, 4)
      const bob = bs.find((c) => c.first_name === 'Bob')
      assert.equal(bob.is_primary, true, 'the first contact on a brand becomes primary')
      assert.equal(bob.role_tag, 'decision_maker')
      assert.equal(bs.filter((c) => c.is_primary).length, 1)
      const a = (await contacts(brand.a))[0]
      assert.deepEqual([a.first_name, a.title, a.role_tag], ['Ann', 'Influencer Partnerships Lead', 'partnerships'], 'name change ignored')
    })

    await check('brand contacts import: the same file again changes nothing', async () => {
      const r = await sup('POST', IMP, { rows, commit: false })
      assert.equal(r.status, 200, JSON.stringify(r.json))
      const rep = r.json.report
      assert.equal(rep.counts.added + rep.counts.updated, 0)
      assert.deepEqual(rep.unchanged.map((x) => x.row), [2])
      assert.equal(reasons(rep)[3], 'already_contact')
      assert.equal(reasons(rep)[11], 'already_contact', 'same LinkedIn on the brand')
    })

    await check('brand contacts import: a guessed role never replaces a set one; a role from the file does', async () => {
      const g = await sup('POST', IMP, { rows: [{ row: 2, brand_id: brand.a, contact_id: ann.id, title: 'Founder' }], commit: true })
      assert.equal(g.status, 200, JSON.stringify(g.json))
      assert.deepEqual(g.json.report.updated[0].fields, { title: 'Founder' })
      const f = await sup('POST', IMP, { rows: [{ row: 2, brand_id: brand.a, contact_id: ann.id, title: 'Founder', role_tag: 'marketing' }], commit: true })
      assert.deepEqual(f.json.report.updated[0].fields, { role_tag: 'marketing' })
      assert.equal((await contacts(brand.a))[0].role_tag, 'marketing')
    })

    await check('Export contacts: CSV columns, one row per contact, empty row for a brand without contacts, re-imports unchanged', async () => {
      const r = await sup('GET', `${B}/export?format=contacts&q=${encodeURIComponent(tag)}`)
      assert.equal(r.status, 200, r.text.slice(0, 200))
      assert.match(r.headers.get('content-disposition') ?? '', /brand_contacts_\d{4}-\d{2}-\d{2}\.csv/)
      const parsed = rules.parseCsv(r.text.replace(/^\uFEFF/, ''))
      assert.deepEqual(parsed[0], [...rules.BRAND_CONTACT_COLUMNS])
      const data = parsed.slice(1).filter((x) => x.some(Boolean))
      const of = (id) => data.filter((x) => x[0] === id)
      assert.equal(of(brand.b).length, 4)
      assert.equal(of(brand.d).length, 1)
      assert.equal(of(brand.d)[0][3], '', 'no contact id')
      assert.equal(rules.isBrandContactsHeaders(parsed[0]), true)
      const back = rules.parseBrandContactRows(parsed[0], parsed.slice(1))
      assert.deepEqual(back.invalid, [])
      const p = await sup('POST', IMP, { rows: back.rows, commit: false })
      assert.equal(p.status, 200, JSON.stringify(p.json))
      assert.equal(p.json.report.counts.added + p.json.report.counts.updated, 0, JSON.stringify(p.json.report.updated))
      assert.equal(p.json.report.counts.skipped, 0, JSON.stringify(p.json.report.skipped))
      assert.equal(p.json.report.counts.no_contact, 1)
    })

    const M1 = getEnv('OUTREACH_TOKEN')
    const M2 = getEnv('TEST_OUTREACH_TOKEN_2')
    if (M1 && M2) {
      await check('brand contacts import: a member reaches only brands they own', async () => {
        const m1 = as(M1)
        const m2 = as(M2)
        const own = await makeBrand(m1, 'm1')
        const row = { row: 2, brand_id: own, first_name: 'Zed', email: `zed@${dom('m1')}` }
        const a = await m1('POST', IMP, { rows: [row], commit: false })
        assert.equal(a.status, 200, JSON.stringify(a.json))
        assert.equal(a.json.report.counts.added, 1)
        const b = await m2('POST', IMP, { rows: [row, { ...row, row: 3, brand_id: null, domain: dom('m1') }], commit: true })
        assert.equal(b.status, 200, JSON.stringify(b.json))
        assert.deepEqual(b.json.report.skipped.map((s) => s.reason), ['brand_not_found', 'brand_not_found'])
        assert.equal((await contacts(own)).length, 0)
        const x = await m2('GET', `${B}/export?format=contacts&q=${encodeURIComponent(tag)}`)
        assert.equal(x.status, 200)
        assert.ok(!x.text.includes(own), 'export scoped to the member')
      })
    } else {
      skip('brand contacts import: member isolation', 'set OUTREACH_TOKEN and TEST_OUTREACH_TOKEN_2')
    }
  } finally {
    // The brands have source outreach-check: deleteTestData() removes them with their contacts.
    if (dncId) {await sup('DELETE', `/api/admin/outreach/dnc/${dncId}`, { reason: 'outreach-check cleanup' })}
  }
}

await pureChecks()
await databaseChecks()
await contactsListsChecks()
await followUpChecks()
await assignmentChecks()
await importBatchChecks()
await partnerChecks()
await agentChecks()
await cutoChecks()
await youtubeRefreshChecks()
await brandContactsChecks()
// ─── Brand signals, sightings, top brands (schema 25) ────────────────────────

async function brandSignalsChecks() {
  const bs = await import(tsUrl('src/lib/outreach/brand-signals.ts'))
  const sql = readFileSync(path.join(REPO_ROOT, 'supabase/outreach_brand_signals_migration.sql'), 'utf8')
  const today = '2026-12-30'
  const sig = (kind, seen_on, extra = {}) => ({ id: `${kind}-${seen_on}`, lead_id: 'B-0001', kind, source_url: `https://example.com/${kind}`, seen_on, event_on: null, evidence: 'x', detail: {}, sighting_id: null, added_via: 'person', added_by: null, created_at: seen_on, ...extra })

  await check('brand signals: weights and windows, mirrored in SQL', () => {
    assert.equal(bs.signalPoints('sponsors_creators', '2026-07-04', today), 40, 'day 179 still counts')
    assert.equal(bs.signalPoints('sponsors_creators', '2026-07-03', today), 0, 'day 180 does not')
    assert.equal(bs.signalPoints('funding', '2026-12-01', today), 20)
    assert.equal(bs.signalPoints('competitor_of', '2026-01-01', today), 25)
    assert.equal(bs.signalPoints('ai_saas_fit', '2025-12-30', today), 0, '365 days: expired')
    assert.equal(bs.signalPoints('yc', '2015-01-01', today), 10, 'YC never expires')
    assert.equal(bs.signalPoints('launch', today, today), 0, 'launch is first-line material, no points')
    for (const [kind, w] of Object.entries(bs.SIGNAL_WEIGHTS)) {
      if (w.points === 0) {continue}
      const line = w.days === null ? `WHEN p_kind = '${kind}' THEN ${w.points}` : new RegExp(`WHEN p_kind = '${kind}'\\s+AND p_today - p_dated < ${w.days} THEN ${w.points}`)
      assert.ok(typeof line === 'string' ? sql.includes(line) : line.test(sql), `SQL points for ${kind}`)
    }
    assert.match(sql, /SELECT 25 \$fn\$/, 'schema version 25')
  })

  await check('brand signals: YC slug from the company name, website match for the backfill', () => {
    assert.equal(bs.ycSlug('Abundant'), 'abundant')
    assert.equal(bs.ycSlug('Acme AI (YC W26)'), 'acme-ai', 'drops the (YC ...) part')
    assert.equal(bs.ycSlug('Café Labs, Inc.'), 'cafe-labs-inc')
    assert.equal(bs.ycSlug('  '), null)
    assert.equal(bs.ycSlug('Adentris (Y Combinator P25)'), 'adentris')
    assert.equal(bs.ycSlug('Andy AI (W24)'), 'andy-ai')
    assert.equal(bs.ycSlug('Carousel (acq. AlphaSense)'), 'carousel-acq-alphasense', 'other brackets are part of the name')
    assert.deepEqual(bs.ycSlugCandidates('Dari (YC F25)', 'usedari.com'), ['dari', 'usedari'])
    assert.deepEqual(bs.ycSlugCandidates('Andy AI (W24)', 'with-andy.com'), ['andy-ai', 'with-andy', 'andy'])
    assert.deepEqual(bs.ycSlugCandidates('Acme', null), ['acme'])
    assert.ok(bs.domainsMatch('https://www.abundant.ai/', 'abundant.ai'))
    assert.ok(bs.domainsMatch('https://app.acme.com', 'acme.com'), 'subdomain of ours')
    assert.ok(!bs.domainsMatch('https://acme.io', 'acme.com'))
    assert.ok(!bs.domainsMatch('https://other.vercel.app', 'acme.vercel.app'), 'shared host: exact only')
    assert.ok(!bs.domainsMatch('https://notacme.com', 'acme.com'), 'suffix without a dot is not a subdomain')
    assert.ok(!bs.domainsMatch(null, 'acme.com'))
    assert.deepEqual(bs.validateSignal({ kind: 'yc', source_url: 'https://www.ycombinator.com/companies/acme', seen_on: today, evidence: 'Listed', detail: { batch: 'p25' } }, today).errors ?? {}, {}, 'Spring batch P25 accepted')
  })

  await check('brand signals: score counts each kind once, best row, removed rows never', () => {
    const r = bs.brandScore([
      sig('sponsors_creators', '2026-12-01', { id: 'a', sighting_id: 's1' }),
      sig('sponsors_creators', '2026-01-01', { id: 'b', sighting_id: 's2' }),
      sig('yc', '2026-03-01'),
      sig('funding', '2026-12-20', { event_on: '2025-01-01' }), // announced 2 years ago: 0
      sig('ai_saas_fit', '2026-12-29', { removed_at: '2026-12-29T00:00:00Z' }),
    ], today)
    assert.equal(r.score, 50)
    assert.equal(r.reasons[0].kind, 'sponsors_creators')
    assert.equal(r.reasons[0].count, 2)
    assert.match(r.reasons[0].text, /2 sightings, latest 2026-12-01/)
    assert.ok(!r.reasons.some((x) => x.kind === 'ai_saas_fit'), 'removed signal left out')
    assert.equal(bs.reasonLine(r.reasons), 'Sponsors creators: 2 sightings, latest 2026-12-01; Y Combinator')
    assert.equal(bs.reasonLine([]), 'No current signal')
  })

  await check('brand signals: personal email domains, mirrored in SQL', () => {
    for (const d of ['gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.co.uk', 'hotmail.com', 'hotmail.fr', 'outlook.com', 'live.co.uk', 'msn.com', 'icloud.com', 'me.com', 'aol.com', 'proton.me', 'protonmail.com', 'qq.com', '163.com', 'Someone@Gmail.com']) {
      assert.ok(bs.isPersonalEmailDomain(d), d)
    }
    for (const d of ['acme.com', 'gmail.acme.com', 'mygmail.com', 'outlook-tools.io', 'faizan@getinfoishai.com', '']) {
      assert.ok(!bs.isPersonalEmailDomain(d), d)
    }
    const tsPattern = bs.PERSONAL_EMAIL_DOMAIN.source
    assert.ok(sql.includes(`'${tsPattern}'`), 'the SQL regex is the same string')
  })

  await check('brand signals: content URLs normalise like the SQL', () => {
    assert.equal(bs.normContentUrl('https://www.youtube.com/watch?v=AbC_12-x&t=30s'), 'youtube.com/watch?v=AbC_12-x')
    assert.equal(bs.normContentUrl('https://youtu.be/AbC_12-x?si=zz'), 'youtube.com/watch?v=AbC_12-x')
    assert.equal(bs.normContentUrl('https://m.youtube.com/watch?feature=share&v=AbC'), 'youtube.com/watch?v=AbC')
    assert.equal(bs.normContentUrl('https://www.instagram.com/p/CxYz/?igsh=1'), 'instagram.com/p/CxYz')
    assert.equal(bs.normContentUrl('HTTPS://X.com/User/status/123/'), 'x.com/User/status/123', 'host lower case, path kept')
    assert.equal(bs.normContentUrl(''), null)
    assert.equal(bs.platformFromUrl('https://youtu.be/x'), 'youtube')
    assert.equal(bs.platformFromUrl('https://twitter.com/a/status/1'), 'twitter')
    assert.equal(bs.platformFromUrl('https://www.tiktok.com/@a/video/1'), 'tiktok')
    assert.equal(bs.platformFromUrl('https://blog.example.com/post'), 'other')
    assert.equal(bs.normDomain('https://www.Example.com:8080/path?q=1'), 'example.com')
  })

  await check('brand signals: a signal needs a public https source, a date and the words of the page', () => {
    const ok = bs.validateSignal({ kind: 'funding', source_url: 'https://techcrunch.com/a', seen_on: '2026-12-29', event_on: '2026-12-10', evidence: 'Raised a $4M seed', detail: { round: 'Seed', amount: '$4M', junk: 'x' } }, today)
    assert.deepEqual(ok.values, { kind: 'funding', source_url: 'https://techcrunch.com/a', seen_on: '2026-12-29', event_on: '2026-12-10', evidence: 'Raised a $4M seed', detail: { round: 'Seed', amount: '$4M' } })
    const e = (input) => bs.validateSignal(input, today).errors
    assert.ok(e({ kind: 'sponsors_creators', source_url: 'https://a.com', seen_on: today, evidence: 'x' }).kind, 'sponsors only from a sighting')
    assert.ok(e({ kind: 'funding', source_url: 'http://a.com', seen_on: today, event_on: today, evidence: 'x' }).source_url, 'https only')
    assert.ok(e({ kind: 'funding', source_url: 'https://localhost', seen_on: today, event_on: today, evidence: 'x' }).source_url, 'a real host')
    assert.ok(e({ kind: 'funding', source_url: 'https://a.com', seen_on: today, evidence: 'x' }).event_on, 'funding needs the announcement date')
    assert.ok(e({ kind: 'launch', source_url: 'https://a.com', seen_on: '2026-12-01', event_on: '2026-12-05', evidence: 'x' }).event_on, 'announced after it was read')
    assert.ok(e({ kind: 'yc', source_url: 'https://a.com', seen_on: '2026-12-31', evidence: 'x' }).seen_on, 'no future date')
    assert.ok(e({ kind: 'yc', source_url: 'https://a.com', seen_on: today, evidence: 'x' }).source_url, 'YC: the directory page only')
    assert.deepEqual(bs.validateSignal({ kind: 'yc', source_url: 'https://www.ycombinator.com/companies/acme', seen_on: today, evidence: 'Listed', detail: { batch: 'w24' } }, today).values.detail, { batch: 'W24' })
    assert.ok(e({ kind: 'yc', source_url: 'https://www.ycombinator.com/companies/acme', seen_on: today, evidence: '' }).evidence, 'evidence required')
    assert.ok(e({ kind: 'competitor_of', source_url: 'https://g2.com/x', seen_on: today, evidence: 'x', detail: {} })['detail.competitor_of'])
    assert.ok(e({ kind: 'ai_saas_fit', source_url: 'https://a.com', seen_on: today, evidence: 'x', detail: { category: 'crypto' } })['detail.category'])
  })

  await check('brand sightings: recorded from the page, with the creator lead and the evidence type', () => {
    const v = bs.validateSighting({ brand_name: 'Acme', brand_domain: 'https://www.Acme.io/pricing', creator_lead_id: 'C-0042', content_url: 'https://www.youtube.com/watch?v=abc', seen_on: today, evidence_type: 'yt_paid_label' }, today)
    assert.deepEqual(v.values, { brand_lead_id: null, brand_name: 'Acme', brand_domain: 'acme.io', creator_lead_id: 'C-0042', content_url: 'https://www.youtube.com/watch?v=abc', platform: 'youtube', seen_on: today, evidence_type: 'yt_paid_label', note: null })
    const e = (input) => bs.validateSighting({ brand_name: 'Acme', brand_domain: 'acme.io', creator_lead_id: 'C-1', content_url: 'https://youtu.be/x', seen_on: today, evidence_type: 'ad_hashtag', ...input }, today).errors
    assert.ok(e({ brand_domain: '' }).brand_domain, 'a new brand needs its domain')
    assert.deepEqual(e({ brand_domain: '', brand_lead_id: 'B-0012' }), {}, 'a known brand by lead id')
    assert.ok(e({ creator_lead_id: '' }).creator_lead_id, 'the creator lead is required')
    assert.ok(e({ evidence_type: 'youtube_api_flag' }).evidence_type, 'no API-flag evidence type')
    assert.ok(e({ content_url: 'youtube.com/watch?v=x' }).content_url, 'https link required')
    assert.ok(e({ seen_on: '2027-01-01' }).seen_on, 'no future date')
    assert.ok(!bs.EVIDENCE_TYPES.some((t) => /api/i.test(t)), 'no evidence type comes from API data')
  })

  await check('sighting cap (schema 26): 20 new brands per key per Karachi day, Cuto brands on the sponsor list', async () => {
    const cap = readFileSync(path.join(REPO_ROOT, 'supabase/outreach_sighting_cap_migration.sql'), 'utf8')
    assert.match(cap, /SELECT 26 \$fn\$/, 'schema version 26')
    assert.match(cap, /outreach_schema_version\(\) < 25/, 'needs 25 first')
    assert.match(cap, /DROP FUNCTION IF EXISTS outreach_brand_sighting_add\(VARCHAR, TEXT, TEXT, VARCHAR, TEXT, VARCHAR, DATE, VARCHAR, TEXT, VARCHAR, VARCHAR\);/, 'old signature dropped')
    assert.match(cap, /pg_advisory_xact_lock\(hashtext\('sighting_cap:' \|\| p_agent_key_id\)\)/, 'one lock per key')
    assert.match(cap, /RAISE EXCEPTION 'outreach_sighting_brand_cap'/)
    assert.match(cap, /AT TIME ZONE 'Asia\/Karachi'/, 'Karachi day')
    assert.ok(cap.includes(`'${bs.BRAND_SOURCE_CUTO}'`), 'Cuto source mirrored')
    assert.equal(rules.listFromSource('brand', bs.BRAND_SOURCE_CUTO), 'sponsor', 'a Cuto brand stays on the sponsor list')
    assert.equal(bs.SIGHTING_NEW_BRANDS_PER_DAY, 20)
    assert.ok(bs.addedByCuto('sponsor_brands_sighting_cuto') && !bs.addedByCuto('sponsor_brands_sighting') && !bs.addedByCuto(null))
    const server = readFileSync(path.join(REPO_ROOT, 'src/lib/outreach/server.ts'), 'utf8')
    assert.match(server, /outreach_sighting_brand_cap: \[429, 'Daily limit reached: this key has added 20 new brands/, 'error text names the same cap')
    const helper = readFileSync(path.join(REPO_ROOT, 'src/lib/outreach/brand-signals-server.ts'), 'utf8')
    assert.match(helper, /caller\.isAgent && !caller\.agentKeyId/, 'an agent call without a key never runs uncapped')
    assert.match(helper, /caller\.isAgent && !capped && !v\.brand_lead_id/, 'before 26 an agent adds no new brands')
  })

  await check('brand signals migration: RLS, service_role only, no made-up YC URLs', () => {
    for (const t of ['brand_sightings', 'brand_signals']) {
      assert.ok(sql.includes(`ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY;`), `${t} RLS`)
      assert.ok(sql.includes(`GRANT SELECT, INSERT, UPDATE, DELETE ON public.${t} TO service_role;`), `${t} grant`)
      assert.ok(!new RegExp(`GRANT[^;]*ON[^;]*${t}[^;]*TO (anon|authenticated)`).test(sql), `${t} no anon grant`)
    }
    assert.ok(!/\buuid\b/i.test(sql), 'ids are VARCHAR(255), never UUID columns')
    assert.match(sql, /extra ->> 'yc_url'\) ~ '\^https:\/\/\(www\\\.\)\?ycombinator\\\.com\/companies\//, 'backfill only from a stored YC directory URL')
    assert.ok(sql.includes("CHECK ((kind = 'sponsors_creators') = (sighting_id IS NOT NULL))"), 'sponsors signal only with a sighting')
    assert.ok(sql.includes("'sponsor_brands_sighting'"), 'new brands land on the sponsor list')
    assert.equal(rules.listFromSource('brand', 'sponsor_brands_sighting'), 'sponsor')
    assert.ok(sql.includes('outreach_key_hashes') && sql.includes("RAISE EXCEPTION 'outreach_dnc'"), 'fingerprints and DNC stop a new brand')
  })
}


async function shortlistChecks() {
  const sl = await import(tsUrl('src/lib/outreach/shortlist.ts'))
  const sql = readFileSync(path.join(REPO_ROOT, 'supabase/outreach_briefs_migration.sql'), 'utf8')
  const brief = (o = {}) => ({
    budget_min: null, budget_max: 2000, budget_currency: 'USD', budget_basis: 'total', countries: ['US'], niches: ['AI & Machine Learning'], platforms: [], formats: [],
    creators_wanted: 3, timeline_start: '2027-01-10', timeline_end: null, deliverables: null, source: null, notes: null, ...o,
  })
  const vet = (status, checked_at = '2026-12-01') => ({ status, verdict: status, checked_at, expires_on: null, reasons: [] })
  const cand = (id, price, o = {}) => ({
    lead_id: id, name: `Creator ${id.slice(2)}`, profile_url: `https://youtube.com/@creator${id.slice(2)}`, niche: 'AI', availability: 'available',
    audience_countries: ['US 40%'], followers: { youtube: 12000 }, rates: [{ platform: 'youtube', format: 'integration', price, currency: 'USD' }],
    vetting: vet('green'), blocked: false, ...o,
  })

  await check('briefs: qualified = budget + market + niche + timeline, mirrored in SQL', () => {
    assert.deepEqual(sl.briefMissing(brief()), [])
    assert.deepEqual(sl.briefMissing(brief({ budget_max: null, countries: [], niches: [], timeline_start: null })), ['budget', 'market', 'niche', 'timeline'])
    assert.deepEqual(sl.briefMissing(brief({ budget_max: null, budget_min: 500, timeline_start: null, timeline_end: '2027-02-01' })), [], 'a minimum or a deadline is enough')
    for (const k of sl.BRIEF_REQUIRED) {assert.ok(sql.includes(`THEN '${k}' END`), `SQL names ${k}`)}
    assert.match(sql, /SELECT 27 \$fn\$/, 'schema version 27')
    assert.match(sql, /outreach_schema_version\(\) < 26/, 'needs 26 first')
    assert.ok(sql.includes('ALTER TABLE brand_briefs ENABLE ROW LEVEL SECURITY;'))
    assert.ok(sql.includes('GRANT SELECT, INSERT, UPDATE, DELETE ON public.brand_briefs TO service_role;'))
    assert.ok(!/GRANT[^;]*\b(anon|authenticated)\b/.test(sql), 'never granted to anon / authenticated')
    assert.ok(!/\bUUID\b/.test(sql), 'ids are VARCHAR(255), no UUID columns')
    assert.match(sql, /p_max_active/, 'active cap passed from the code')
    assert.match(sql, /pg_advisory_xact_lock\(hashtext\('brief_shortlists_active'\)\)/, 'one lock for the active count')
  })

  await check('briefs: working days since confirmed (Mon to Fri), stale after 5', () => {
    assert.equal(sl.workingDaysSince('2026-12-25', '2026-12-25'), 0)
    assert.equal(sl.workingDaysSince('2026-12-25', '2026-12-28'), 1, 'Fri to Mon: the weekend does not count')
    assert.equal(sl.workingDaysSince('2026-12-21', '2026-12-28'), 5)
    assert.ok(!sl.briefStale('2026-12-21', '2026-12-28'))
    assert.ok(sl.briefStale('2026-12-21', '2026-12-29'))
    assert.match(sql, /extract\(isodow FROM d\) < 6/, 'SQL skips Saturday and Sunday')
    assert.match(sql, /outreach_working_days_since\(.*v_today\) > 5/, 'SQL stale after 5')
  })

  await check('briefs: validation (countries to codes, dates, budget order, sizes)', () => {
    const ok = sl.validateBrief({ budget_max: '2,000', countries: 'USA, uk', niches: ['AI & Machine Learning'], timeline_start: '2027-01-10', creators_wanted: '5' })
    assert.deepEqual(ok.errors, {})
    assert.equal(ok.values.budget_max, 2000)
    assert.deepEqual(ok.values.countries, ['US', 'GB'])
    assert.equal(ok.values.creators_wanted, 5)
    const bad = sl.validateBrief({ budget_min: 900, budget_max: 100, countries: ['Atlantis'], timeline_start: '2027-02-01', timeline_end: '2027-01-01', creators_wanted: 99, platforms: ['myspace'] })
    for (const k of ['budget_max', 'countries', 'timeline_end', 'creators_wanted', 'platforms']) {assert.ok(bad.errors[k], `error on ${k}`)}
  })

  await check('shortlist: ranking leaves out blocked, unvetted, booked, unpriced and over-budget creators, with the reason', () => {
    const { ranked, leftOut } = sl.rankCandidates([
      cand('C-1', 500),
      cand('C-2', 400, { vetting: vet('amber') }),
      cand('C-3', 300, { audience_countries: ['GB 70%'], niche: 'Gaming' }),
      cand('C-4', 100, { blocked: true }),
      cand('C-5', 100, { vetting: vet('red') }),
      cand('C-6', 100, { vetting: undefined }),
      cand('C-7', 100, { availability: 'booked' }),
      cand('C-8', 100, { rates: [{ platform: 'youtube', format: 'integration', price: 100, currency: 'EUR' }] }),
      cand('C-9', 5000),
    ], brief())
    assert.deepEqual(ranked.map((r) => r.lead_id), ['C-1', 'C-2', 'C-3'], 'green + US + niche first, then amber, then the rest')
    assert.deepEqual(ranked[0].why, ['vetting green', 'audience in US', 'niche AI', 'available'])
    assert.equal(ranked[0].fee, 50, '10% of the creator fee per row')
    const reasons = Object.fromEntries(leftOut.map((l) => [l.lead_id, l.reason]))
    assert.equal(reasons['C-4'], 'blocked from campaigns')
    assert.equal(reasons['C-5'], 'vetting red')
    assert.equal(reasons['C-6'], 'not vetted')
    assert.equal(reasons['C-7'], 'booked')
    assert.match(reasons['C-8'], /no USD rate/)
    assert.match(reasons['C-9'], /above the budget/)
  })

  await check('shortlist: fees 10% per row, $100 minimum once per deal, picks stay within the budget', () => {
    const usd = { basis: 'total', feeMinimum: 100 }
    const t = sl.shortlistTotals([{ price: 300, fee: 30 }, { price: 200, fee: 20 }], 'USD', 1000, usd)
    assert.equal(t.creators_subtotal, 500)
    assert.equal(t.infoishai_fee, 100, '10% is 50: the $100 minimum applies')
    assert.ok(t.minimum_applied)
    assert.equal(t.total, 600)
    const big = sl.shortlistTotals([{ price: 3000, fee: 300 }], 'USD', null, usd)
    assert.equal(big.infoishai_fee, 300)
    assert.ok(!big.minimum_applied)
    assert.equal(sl.shortlistTotals([], 'USD', 100, usd).infoishai_fee, 0, 'no creators, no fee')
    const ranked = sl.rankCandidates([cand('C-1', 900), cand('C-2', 900), cand('C-3', 150)], brief({ budget_max: 1200 })).ranked
    const pick = sl.pickShortlist(ranked, brief({ budget_max: 1200 }), null, 100)
    assert.deepEqual(pick.rows.map((r) => r.lead_id), ['C-3', 'C-1'], 'C-2 would pass 1,200; C-3 still fits')
    assert.equal(pick.totals.total, 1155, '1,050 + 10% fee 105')
    assert.ok(pick.totals.within_budget)
    assert.deepEqual(pick.overBudget.map((o) => o.lead_id), ['C-2'])
    assert.equal(sl.pickShortlist(ranked, brief({ budget_max: null, creators_wanted: 1 }), null, 100).rows.length, 1, 'size wanted')
  })

  await check('shortlist: CSV and text carry no vetting verdict or ids, cells cannot run as formulas', () => {
    const { ranked } = sl.rankCandidates([cand('C-1', 500, { name: '=HYPERLINK("x")' })], brief())
    const { rows, totals } = sl.pickShortlist(ranked, brief(), null, 100)
    const csv = sl.shortlistCsv(rows, totals)
    assert.ok(csv.includes(`"'=HYPERLINK(""x"")"`), 'formula escaped')
    assert.ok(!/C-1\b/.test(csv) && !/green|amber/i.test(csv), 'no lead id or verdict')
    assert.match(csv, /Audience and traffic verified on 1 Dec 2026/)
    assert.match(csv, /Infoishai fee \(minimum \$100 per deal\),,,,,,100\.00/)
    const text = sl.shortlistPlainText(rows, totals)
    assert.ok(!/green|amber|C-1\b/i.test(text))
    assert.match(text, /Total: \$600/)
  })

  await check('shortlist: content version moves with creators, rates and total; Cuto text rules', () => {
    const { ranked } = sl.rankCandidates([cand('C-1', 500), cand('C-2', 400)], brief())
    const { rows, totals } = sl.pickShortlist(ranked, brief(), null, 100)
    const p = { creator_lead_ids: rows.map((r) => r.lead_id), rows, totals, left_out: [] }
    const v = sl.shortlistVersion(p)
    assert.match(v, /^v[0-9a-f]{16}$/)
    assert.equal(sl.shortlistVersion({ ...p, left_out: [{ lead_id: 'C-9' }] }), v, 'left_out does not change the version')
    assert.notEqual(sl.shortlistVersion(sl.syncShortlistPayload({ ...p, creator_lead_ids: ['C-1'] })), v, 'a creator taken off changes it')
    assert.notEqual(sl.shortlistVersion({ ...p, rows: rows.map((r, i) => (i === 0 ? { ...r, price: r.price + 1 } : r)) }), v, 'a rate change changes it')
    assert.deepEqual(sl.cutoReviewProblems('Fits the brief. Starts 2027-01-10, total $1,000.', 'Hi, here is the list: https://infoishai.com/pricing'), [])
    const bad = sl.cutoReviewProblems('Good list \u2014 check C-2', 'Mail me at a@b.com or +44 20 7946 0958, see https://example.com. No platform fees, escrow.')
    assert.equal(bad.length, 5, JSON.stringify(bad))
  })

  await check('shortlist: an edited item keeps rows and totals in step with the creators left', () => {
    const { ranked } = sl.rankCandidates([cand('C-1', 500), cand('C-2', 400)], brief())
    const { rows, totals } = sl.pickShortlist(ranked, brief(), null, 100)
    const out = sl.syncShortlistPayload({ creator_lead_ids: ['C-2'], rows, totals })
    assert.deepEqual(out.rows.map((r) => r.lead_id), ['C-2'])
    assert.equal(out.totals.creators_subtotal, 400)
    assert.equal(out.totals.total, 500)
    assert.deepEqual(sl.syncShortlistPayload({ creator_lead_ids: ['C-9'] }), { creator_lead_ids: ['C-9'] }, 'an agent shortlist without rows is untouched')
    const old = { ...totals }
    delete old.budget_basis
    delete old.fee_minimum
    const legacy = sl.syncShortlistPayload({ creator_lead_ids: ['C-2'], rows, totals: old })
    assert.equal(legacy.totals.budget_basis, 'total', 'a shortlist built before schema 28 stays a total budget')
    assert.equal(legacy.totals.fee_minimum, 100, 'with the USD minimum')
  })

  await check('briefs: budget basis per creator (default) or total, mirrored in the schema 28 migration', () => {
    const sql28 = readFileSync(path.join(REPO_ROOT, 'supabase/outreach_brief_budget_basis_migration.sql'), 'utf8')
    assert.match(sql28, /SELECT 28 \$fn\$/, 'schema version 28')
    assert.match(sql28, /outreach_schema_version\(\) < 27/, 'needs 27 first')
    assert.match(sql28, /budget_basis TEXT NOT NULL DEFAULT 'per_creator'/)
    for (const b of sl.BUDGET_BASES) {assert.ok(sql28.includes(`'${b}'`), `SQL allows ${b}`)}
    assert.match(sql28, /'\{"GBP": 80, "EUR": 90\}'/, 'seeds the GBP / EUR minimums')
    assert.equal(sl.validateBrief({}).values.budget_basis, 'per_creator', 'default per creator')
    assert.equal(sl.validateBrief({ budget_basis: 'total' }).values.budget_basis, 'total')
    assert.ok(sl.validateBrief({ budget_basis: 'monthly' }).errors.budget_basis)
  })

  await check('shortlist: per creator budget leaves out a rate plus 10% above the max, no cut across rows', () => {
    const b = brief({ budget_basis: 'per_creator', budget_max: 1100, creators_wanted: null })
    const { ranked, leftOut } = sl.rankCandidates([cand('C-1', 1000), cand('C-2', 1001), cand('C-3', 900), cand('C-4', 950)], b)
    assert.deepEqual(ranked.map((r) => r.lead_id).sort(), ['C-1', 'C-3', 'C-4'], '1,000 + 100 = 1,100 fits; 1,001 + 100.10 does not')
    assert.match(leftOut.find((l) => l.lead_id === 'C-2').reason, /plus 10% is above the \$1,100 per creator budget/)
    const pick = sl.pickShortlist(ranked, b, null, 100)
    assert.equal(pick.rows.length, 3, 'all three taken: the total (3,135) passes 1,100 and that is fine per creator')
    assert.deepEqual(pick.overBudget, [])
    assert.ok(pick.totals.within_budget)
    assert.equal(pick.totals.budget_basis, 'per_creator')
    assert.equal(pick.totals.total, 3135)
    const tot = sl.rankCandidates([cand('C-1', 1050)], brief({ budget_max: 1100 }))
    assert.equal(tot.ranked.length, 1, 'total basis: a single rate up to the max still ranks')
  })

  await check('shortlist: default size 5, still editable up to 50', () => {
    assert.equal(sl.SHORTLIST_DEFAULT_SIZE, 5)
    const many = Array.from({ length: 12 }, (_, i) => cand(`C-${i + 1}`, 100 + i))
    const b = brief({ budget_basis: 'per_creator', budget_max: null, creators_wanted: null })
    const { ranked } = sl.rankCandidates(many, b)
    assert.equal(sl.pickShortlist(ranked, b, null, 100).rows.length, 5)
    assert.equal(sl.pickShortlist(ranked, b, 8, 100).rows.length, 8)
    assert.equal(sl.pickShortlist(ranked, b, 999, 100).rows.length, 12, 'capped at 50, here all 12')
  })

  await check('shortlist: deal minimum outside USD from the setting (GBP 80, EUR 90), never skipped', () => {
    assert.equal(sl.feeMinimum('USD', { USD: 1 }), 100, 'USD is fixed at $100, never a setting')
    assert.equal(sl.feeMinimum('GBP', {}), 80)
    assert.equal(sl.feeMinimum('eur', null), 90)
    assert.equal(sl.feeMinimum('GBP', { GBP: 85 }), 85, 'the setting wins over the default')
    assert.equal(sl.feeMinimum('CAD', {}), null, 'no amount set: the build refuses to queue')
    assert.equal(sl.feeMinimum('CAD', { CAD: 135 }), 135)
    assert.deepEqual(sl.parseFeeMinimums({ gbp: '85', USD: 5, CAD: -1, AUD: 'x', SGD: 130 }), { GBP: 85, SGD: 130 })
    const b = brief({ budget_currency: 'GBP', budget_basis: 'per_creator', budget_max: null })
    const { ranked } = sl.rankCandidates([cand('C-1', 300, { rates: [{ platform: 'youtube', format: 'integration', price: 300, currency: 'GBP' }] })], b)
    const pick = sl.pickShortlist(ranked, b, null, sl.feeMinimum('GBP', {}))
    assert.equal(pick.totals.infoishai_fee, 80, '10% is 30: the GBP 80 minimum applies')
    assert.ok(pick.totals.minimum_applied)
    assert.equal(pick.totals.total, 380)
    assert.match(sl.shortlistCsv(pick.rows, pick.totals), /Infoishai fee \(minimum £80 per deal\),,,,,,80\.00/)
    assert.match(sl.shortlistPlainText(pick.rows, pick.totals), /Infoishai fee: £80 \(minimum £80 per deal\)/)
  })
}

async function sendingChecks() {
  const sd = await import(tsUrl('src/lib/outreach/sending.ts'))
  const sql = readFileSync(path.join(REPO_ROOT, 'supabase/outreach_sending_migration.sql'), 'utf8')

  await check('sending migration (schema 29): RLS, service_role only, needs 28 and the queue migration', () => {
    assert.match(sql, /SELECT 29 \$fn\$/)
    assert.match(sql, /outreach_schema_version\(\) < 28/)
    assert.match(sql, /column_name = 'closed_reason'/)
    for (const t of ['outreach_sends', 'brand_fit_checks', 'outreach_email_domains']) {
      assert.ok(sql.includes(`ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY;`), `${t} RLS`)
      assert.ok(sql.includes(`GRANT SELECT, INSERT, UPDATE, DELETE ON public.${t} TO service_role;`), `${t} grant`)
    }
    assert.ok(!/GRANT[^;]*\b(anon|authenticated)\b/.test(sql), 'never granted to anon / authenticated')
    assert.ok(!/\bUUID\b/.test(sql), 'ids are VARCHAR(255)')
    assert.match(sql, /'post_draft', 'outreach_email'\)\)/, 'approvals type outreach_email added, post_draft kept')
    assert.equal((sql.match(/FUNCTION outreach_send_bounce_gate\(p_mailbox_id/g) ?? []).length, 1, 'one gate definition')
  })

  await check('sending: windows US / CA 10-14 Eastern, UK / EU 09-17 local, else 13-17 UTC, Mon to Fri, mirrored in SQL', () => {
    assert.deepEqual(sd.sendWindow('US'), { zone: 'America/New_York', start: 10, end: 14, label: '10:00 to 14:00 Eastern' })
    assert.equal(sd.sendWindow('ca').zone, 'America/New_York')
    assert.equal(sd.sendWindow('GB').zone, 'Europe/London')
    assert.equal(sd.sendWindow('DE').start, 9)
    assert.equal(sd.sendWindow(null).zone, 'UTC')
    assert.equal(sd.sendWindow('PK').start, 13)
    const w = sd.sendWindow('US')
    assert.ok(!sd.sendWindowOk(w, new Date('2027-01-05T14:30:00Z')), 'Tue 09:30 Eastern is before the start')
    assert.ok(sd.sendWindowOk(w, new Date('2027-01-05T15:00:00Z')), 'Tue 10:00 Eastern')
    assert.ok(sd.sendWindowOk(w, new Date('2027-01-05T18:59:00Z')), 'Tue 13:59 Eastern')
    assert.ok(!sd.sendWindowOk(w, new Date('2027-01-05T19:00:00Z')), 'Tue 14:00 Eastern is the end')
    assert.ok(!sd.sendWindowOk(w, new Date('2027-01-09T15:00:00Z')), 'Saturday')
    assert.ok(sd.sendWindowOk(sd.sendWindow('GB'), new Date('2027-07-06T15:30:00Z')), 'UK summer time 16:30')
    assert.ok(!sd.sendWindowOk(sd.sendWindow('GB'), new Date('2027-07-06T16:30:00Z')), 'UK summer time 17:30')
    assert.match(sql, /extract\(isodow FROM \(p_at AT TIME ZONE p_zone\)\) < 6/)
    assert.match(sql, /extract\(hour FROM \(p_at AT TIME ZONE p_zone\)\) < p_end/)
  })

  await check('sending: working days for the follow-up (4) and warm-up caps, mirrored in SQL', () => {
    assert.equal(sd.businessDaysBetween('2027-01-08', '2027-01-14'), 4, 'Fri to Thu')
    assert.equal(sd.addBusinessDays('2027-01-08', 4), '2027-01-14')
    assert.equal(sd.addBusinessDays('2027-01-04', 4), '2027-01-08')
    assert.equal(sd.mailboxSendCap(null, 0, 5, 'brand', '2027-01-04'), 2, 'not sending yet = week 1')
    assert.equal(sd.mailboxSendCap('2027-01-04', 0, 5, 'brand', '2027-01-10'), 2)
    assert.equal(sd.mailboxSendCap('2027-01-04', 0, 5, 'brand', '2027-01-11'), 3, 'week 2')
    assert.equal(sd.mailboxSendCap('2027-01-04', 0, 5, 'creator', '2027-01-18'), 3, 'week 3 creators')
    assert.equal(sd.mailboxSendCap('2027-01-04', 0, 10, 'brand', '2027-01-25'), 6, 'week 4 = +1')
    assert.equal(sd.mailboxSendCap('2027-01-04', 0, 5, 'brand', '2027-03-01'), 5, 'never above the cap set')
    assert.equal(sd.mailboxSendCap('2027-01-04', 7, 5, 'brand', '2027-01-11'), 2, 'a held week pushes it back')
    assert.equal(sd.warmupWeek('2027-01-04', 0, '2027-01-18'), 3)
    assert.match(sql, /WHEN 0 THEN 2 WHEN 1 THEN 3 WHEN 2 THEN 5 ELSE 5 \+ \(week - 2\)/)
    assert.match(sql, /WHEN 0 THEN 1 WHEN 1 THEN 2 WHEN 2 THEN 3 ELSE 3 \+ \(week - 2\)/)
    assert.match(sql, /outreach_business_days_between\(\(v_first\.sent_at AT TIME ZONE 'Asia\/Karachi'\)::date, v_today\) < 4/)
  })

  await check('sending: bounce gate at 3+ bounces and over 5% of the last 50, or any complaint; 2 clean weeks', () => {
    const mk = (n, b, c = 0) => Array.from({ length: n }, (_, i) => ({ bounced: i < b, complaint: i < c }))
    assert.ok(!sd.bounceGate(mk(50, 2)).tripped, '2 bounces never trip')
    assert.ok(sd.bounceGate(mk(50, 3)).tripped, '3 of 50 = 6%')
    assert.ok(!sd.bounceGate(mk(60, 3).slice(0, 50).map((x, i) => ({ ...x, bounced: i < 2 }))).tripped)
    assert.ok(!sd.bounceGate([...mk(3, 3), ...mk(57, 0)].slice(0, 50)).tripped === false)
    assert.ok(sd.bounceGate(mk(10, 0, 1)).tripped, 'one complaint pauses')
    assert.match(sql, /v_bounces >= 3 AND v_bounces \* 100 > v_sends \* 5/)
    assert.match(sql, /ORDER BY sent_at DESC LIMIT 50/)
    assert.deepEqual(sd.bulkApproveUnlocked('2027-01-01', null, '2027-01-15'), { ok: true, reason: null })
    assert.equal(sd.bulkApproveUnlocked('2027-01-01', '2027-01-10', '2027-01-15').ok, false, 'a pause restarts the 2 weeks')
    assert.equal(sd.bulkApproveUnlocked(null, null, '2027-01-15').ok, false)
  })

  await check('sending: never from infoishai.com or a shared address; DNS checks for Hostinger mail', () => {
    assert.match(sd.mailboxSendProblem('faizan@infoishai.com'), /separate sending domain/)
    assert.match(sd.mailboxSendProblem('hello@getinfoishai.com'), /shared address/)
    assert.match(sd.mailboxSendProblem('alerts@getinfoishai.com'), /shared address/)
    assert.equal(sd.mailboxSendProblem('faizan@getinfoishai.com'), null)
    const good = sd.evaluateDns('x.com', { mx: ['mx1.hostinger.com'], spf: ['v=spf1 include:_spf.mail.hostinger.com ~all'], dmarc: ['v=DMARC1; p=none'], dkim: [{ selector: 'hostingermail-a', cname: ['hostingermail-a.dkim.mail.hostinger.com'], txt: [] }] })
    assert.ok(good.ok, JSON.stringify(good.problems))
    // Hostinger's current names: each CNAME must point to its own target (trailing dot and case ignored).
    const ans = (selector, cname = [], txt = []) => ({ selector, cname, txt })
    assert.ok(sd.dkimPasses([ans('hostingermail-a', ['hostingermail-a.dkim.mail.hostinger.com'])]))
    assert.ok(sd.dkimPasses([ans('hostingermail-a'), ans('hostingermail-b', ['HostingerMail-B.dkim.mail.hostinger.com.'])]))
    assert.ok(!sd.dkimPasses([ans('hostingermail-a', ['hostingermail-b.dkim.mail.hostinger.com'])]), 'a must point to a')
    assert.ok(!sd.dkimPasses([ans('hostingermail-a', ['evil.example.com'])]))
    assert.ok(!sd.dkimPasses([ans('hostingermail-a', [], ['v=DKIM1; p=MIIB'])]), 'current names need the CNAME')
    // The older names still pass with a CNAME or a key.
    assert.ok(sd.dkimPasses([ans('hostingermail1', ['hostingermail1.dkim.mail.hostinger.com'])]))
    assert.ok(sd.dkimPasses([ans('hostingermail2', [], ['v=DKIM1; k=rsa; p=MIIBIjAN'])]))
    assert.ok(!sd.dkimPasses([ans('hostingermail3', [], ['v=spf1 ~all'])]))
    assert.ok(!sd.dkimPasses([ans('default', ['x.dkim.mail.hostinger.com'])]), 'other selectors never count')
    assert.ok(!sd.dkimPasses([]))
    assert.deepEqual(sd.HOSTINGER_DKIM_SELECTORS, ['hostingermail-a', 'hostingermail-b', 'hostingermail-c', 'hostingermail1', 'hostingermail2', 'hostingermail3'])
    const getinfoishai = sd.evaluateDns('getinfoishai.com', { mx: ['mx1.hostinger.com'], spf: ['v=spf1 include:_spf.mail.hostinger.com ~all'], dmarc: ['v=DMARC1; p=none'],
      dkim: ['a', 'b', 'c'].map((x) => ans(`hostingermail-${x}`, [`hostingermail-${x}.dkim.mail.hostinger.com`])).concat(['1', '2', '3'].map((x) => ans(`hostingermail${x}`))) })
    assert.ok(getinfoishai.ok && getinfoishai.dkim, 'the a/b/c records with no old names pass')
    const bad = sd.evaluateDns('x.com', { mx: [], spf: ['v=spf1 ~all', 'v=spf1 include:x ~all'], dmarc: [], dkim: [] })
    assert.equal(bad.problems.length, 4)
    assert.ok(!sd.evaluateDns('x.com', { mx: ['a'], spf: ['v=spf1 include:_spf.google.com ~all'], dmarc: ['v=DMARC1'], dkim: [ans('hostingermail-a', ['hostingermail-a.dkim.mail.hostinger.com'])] }).spf)
  })

  await check('sending: first lines come only from a stored signal, fixed words, no competitor line', () => {
    const sig = (kind, o = {}) => ({ id: 's1', kind, source_url: 'https://x.com', evidence: 'AI notes for sales teams \u2014 fast', detail: {}, seen_on: '2026-11-03', event_on: null, ...o })
    assert.equal(sd.firstLine('Acme', null), null, 'no signal, no line')
    assert.equal(sd.firstLine('Acme', sig('competitor_of')), null)
    assert.equal(sd.firstLine('Acme', sig('sponsors_creators', { platform: 'youtube', sighting_seen_on: '2026-10-20' })), 'I saw Acme sponsor a creator on YouTube in October 2026.')
    assert.equal(sd.firstLine('Acme', sig('funding', { detail: { round: 'Series A' }, event_on: '2026-09-01' })), 'Congrats on the Series A for Acme (September 2026).')
    assert.equal(sd.firstLine('Acme', sig('yc', { detail: { batch: 'W24' } })), "I saw Acme is in Y Combinator's W24 batch.")
    assert.equal(sd.firstLine('Acme', sig('ai_saas_fit')), 'I came across Acme: "AI notes for sales teams, fast."', 'the page line, dashes out')
    assert.equal(sd.cleanQuote('a'.repeat(100) + ' ' + 'b'.repeat(100)).length, 100, 'cut at a word')
    assert.equal(sd.creatorTypes('devtool', 'US'), 'developer and coding creators on YouTube and X, with audiences in the US and Canada')
    assert.equal(sd.creatorTypes(null, 'DE'), 'tech and AI creators on YouTube, X and LinkedIn, with audiences in Europe')
  })

  await check('sending: brand emails follow the templates, with STOP, signature and company line', () => {
    const mb = { id: 'm1', address: 'faizan@getinfoishai.com', sender_first_name: 'Faizan', sender_title: 'founder', signature: 'Faizan Islam, Founder, Infoishai' }
    assert.deepEqual(sd.mailboxIdentityMissing({ ...mb, signature: ' ' }), ['signature line'])
    const dm = sd.renderBrandFirst({ company: 'Acme', firstName: 'Sara Khan', roleTag: 'decision_maker', line: 'I saw Acme in the Y Combinator directory.', creatorTypes: sd.creatorTypes('ai', 'US'), mailbox: mb })
    assert.equal(dm.template, 'brand_dm_v1')
    assert.equal(dm.subject, 'Tech creators for Acme')
    assert.match(dm.body, /^Hi Sara,\n\nI saw Acme in the Y Combinator directory\.\n\nI run Infoishai\./)
    assert.ok(dm.body.endsWith(`\n\nBest,\nFaizan Islam, Founder, Infoishai\n${sd.COMPANY_LINE}\n${sd.STOP_LINE}`), 'STOP line last, under the company line')
    assert.equal(dm.body.split(sd.STOP_LINE).length, 2, 'one STOP line')
    for (const body of [
      ...['decision_maker', 'marketing', 'partnerships'].map((r) => sd.renderBrandFirst({ company: 'Acme', firstName: 'Ann', roleTag: r, line: 'x', creatorTypes: 'y', mailbox: mb }).body),
      sd.renderBrandFollowUp({ company: 'Acme', firstName: 'Ann', firstSubject: 's', mailbox: mb }).body,
      sd.renderCreatorFirst({ channelName: 'c', firstName: 'Sam', niche: 'n', line: 'x', mailbox: mb }).body,
      sd.renderCreatorFollowUp({ firstName: 'Sam', firstSubject: 's', freshLine: 'x', mailbox: mb }).body,
    ]) {assert.ok(body.endsWith(`${sd.COMPANY_LINE}\n${sd.STOP_LINE}`), 'every template ends with the company line, then STOP')}
    assert.match(sd.COMPANY_LINE, /^Infoishai Ltd, Office 2431, 85 Dunstall Hill, Wolverhampton, WV6 0SR/)
    assert.deepEqual(sd.emailProblems(dm.subject, dm.body), [])
    assert.equal(sd.renderBrandFirst({ company: 'Acme', firstName: 'Ann', roleTag: 'marketing', line: 'x', creatorTypes: 'y', mailbox: mb }).subject, 'Creator shortlist for Acme')
    assert.equal(sd.brandTemplate('partnerships'), 'brand_part_v1')
    assert.equal(sd.brandTemplate('unknown'), 'brand_dm_v1')
    const fu = sd.renderBrandFollowUp({ company: 'Acme', firstName: 'Sara', firstSubject: dm.subject, mailbox: mb })
    assert.equal(fu.subject, 'Re: Tech creators for Acme')
    assert.deepEqual(sd.emailProblems(fu.subject, fu.body), [])
    const bad = sd.emailProblems('Hi \u2014 {company}', 'See https://example.com, no platform fees')
    assert.equal(bad.length, 6, JSON.stringify(bad))
    // Brand first emails offer 3 to 5 creators.
    for (const role of ['decision_maker', 'marketing', 'partnerships']) {
      assert.match(sd.renderBrandFirst({ company: 'Acme', firstName: 'Ann', roleTag: role, line: 'x', creatorTypes: 'y', mailbox: mb }).body, /\b3 to 5\b/, role)
    }
    assert.match(fu.body, /\b3 to 5\b/)
    // Only hype words are refused; everyday words pass.
    const everyday = dm.body.replace('I run Infoishai.', 'I run Infoishai. You can just reply, and that could really help, maybe.')
    assert.deepEqual(sd.emailProblems(dm.subject, everyday), [])
    assert.deepEqual(sd.emailProblems(dm.subject, dm.body.replace('I run Infoishai.', 'An exciting, game-changer fit.')), ['Hype words: game-changer, exciting.'])
    assert.equal(sd.CREATOR_FEE_LINE, "Free to join. On paid managed deals we bring you, Infoishai's fee is 10% of the creator fee.")
  })

  await check('sending: the signature keeps its line breaks (1 to 3 plain-text lines) under Best, above the company line', () => {
    const mb = { id: 'm1', address: 'faizan@getinfoishai.com', sender_first_name: 'Faizan', sender_title: 'Founder', signature: 'Faizan Islam\r\nFounder, Infoishai' }
    assert.equal(sd.signatureBlock(mb), `Best,\nFaizan Islam\nFounder, Infoishai\n${sd.COMPANY_LINE}`)
    assert.equal(sd.signatureBlock({ ...mb, signature: '  Farhan Islam \n\n Co-Founder, Infoishai  \n' }), `Best,\nFarhan Islam\nCo-Founder, Infoishai\n${sd.COMPANY_LINE}`, 'trimmed, empty lines dropped')
    assert.equal(sd.signatureBlock({ ...mb, signature: 'Faizan Islam, Founder, Infoishai' }), `Best,\nFaizan Islam, Founder, Infoishai\n${sd.COMPANY_LINE}`, 'a one-line signature still works')
    assert.deepEqual(sd.cleanSignature('Faizan Islam\r\nFounder, Infoishai'), { value: 'Faizan Islam\nFounder, Infoishai', error: null })
    assert.deepEqual(sd.cleanSignature('  '), { value: null, error: null })
    assert.match(sd.cleanSignature('a\nb\nc\nd').error, /3 lines/)
    assert.match(sd.cleanSignature('x'.repeat(81)).error, /80 characters/)
    assert.match(sd.cleanSignature('Faizan\n<b>Founder</b>').error, /Plain text/)
    assert.match(sd.cleanSignature('Faizan\nhttps://infoishai.com').error, /Plain text/)
    const e = sd.renderBrandFirst({ company: 'Acme', firstName: 'Sara', roleTag: 'decision_maker', line: 'I saw Acme in the Y Combinator directory.', creatorTypes: 'y', mailbox: mb })
    assert.ok(e.body.endsWith(`\n\nBest,\nFaizan Islam\nFounder, Infoishai\n${sd.COMPANY_LINE}\n${sd.STOP_LINE}`))
    assert.deepEqual(sd.emailProblems(e.subject, e.body), [])
    const route = readFileSync(path.join(REPO_ROOT, 'src/app/api/admin/outreach/sending/mailboxes/[id]/route.ts'), 'utf8')
    assert.ok(route.includes('cleanSignature(b.signature)'), 'the route saves the cleaned signature')
  })

  await check('sending: creator first email (C1) from the video noted at the check, word for word', () => {
    const mb = { id: 'm1', address: 'farhan@getinfoishai.com', sender_first_name: 'Farhan', sender_title: 'Co-founder', signature: 'Farhan, Co-founder, Infoishai' }
    assert.equal(sd.creatorFirstLine('Cursor vs Copilot \u2014 a week of tests', 'https://www.youtube.com/watch?v=abc'), 'I watched your video "Cursor vs Copilot, a week of tests".')
    assert.equal(sd.creatorFirstLine('My AI stack', 'https://www.linkedin.com/posts/x-123'), 'I watched your post "My AI stack".')
    assert.equal(sd.creatorFirstLine('', 'https://www.youtube.com/watch?v=abc'), null)
    assert.equal(sd.creatorFirstLine('Title', null), null)
    assert.equal(sd.creatorFirstLine('Title', 'http://youtube.com/watch?v=a'), null, 'https only')
    const line = sd.creatorFirstLine('Cursor vs Copilot', 'https://youtu.be/abc')
    const e = sd.renderCreatorFirst({ channelName: 'Dev With Sam', firstName: 'Sam Lee', niche: 'Developer Tools', line, mailbox: mb })
    assert.equal(e.template, 'creator_first_v1')
    assert.equal(e.subject, 'Paid collabs for Dev With Sam (Developer Tools brands)')
    assert.equal(e.body, [
      'Hi Sam,',
      'I watched your video "Cursor vs Copilot".',
      "I'm Farhan, co-founder of Infoishai. We connect tech and AI brands with creators for paid deals on YouTube, X, LinkedIn, TikTok and Instagram.",
      "We're building creator shortlists for tech and AI brands. To include you, please send:\n- Your rates or packages, per platform and format\n- Your top 3 audience countries",
      sd.CREATOR_FEE_LINE,
      `Best,\nFarhan, Co-founder, Infoishai\n${sd.COMPANY_LINE}\n${sd.STOP_LINE}`,
    ].join('\n\n'))
    assert.deepEqual(sd.emailProblems(e.subject, e.body), [])
    assert.match(sd.renderCreatorFirst({ channelName: 'x', firstName: 'y', niche: 'z', line, mailbox: { ...mb, sender_title: 'CEO' } }).body, /I'm Farhan, CEO of Infoishai/)
    const tpl = readFileSync(path.join(REPO_ROOT, 'docs/outreach-templates.md'), 'utf8').replace(/\r\n/g, '\n')
    for (const part of ['We connect tech and AI brands with creators for paid deals on YouTube, X, LinkedIn, TikTok and Instagram.', "We're building creator shortlists for tech and AI brands. To include you, please send:", '- Your rates or packages, per platform and format', '- Your top 3 audience countries', '**Subject:** Paid collabs for {channel_name} ({niche} brands)']) {
      assert.ok(tpl.includes(part), `template text: ${part}`)
    }
    const srv = readFileSync(path.join(REPO_ROOT, 'src/lib/outreach/sending-server.ts'), 'utf8')
    assert.ok(srv.includes("rpc('outreach_send_creator_queue'") && srv.includes("pickMailbox(live, 'creator'"), 'the planner drafts creator emails on the creator stream')
    assert.ok(srv.includes("settings.modes.creator === 'approve_each'"), 'creator emails only in approve-each mode')
  })

  await check('sending: the company name in an email (batch tags stripped, Apollo names from the homepage, else needs name check)', () => {
    for (const [inp, out] of [['Acme (YC X25)', 'Acme'], ['Acme (Y Combinator P25)', 'Acme'], ['Acme (W24)', 'Acme'], ['Acme [YC S23]', 'Acme'], ['Acme (YC)', 'Acme'],
      ['Acme (Winter 2024)', 'Acme'], ['Acme YC W24', 'Acme'], ['Acme - YC S21', 'Acme'], ['BuildXAgent (test)', 'BuildXAgent (test)'], ['Acme Inc', 'Acme Inc'], ['Acme PYC', 'Acme PYC'], ['PYC Labs', 'PYC Labs']]) {
      assert.equal(sd.stripBatchTags(inp), out, inp)
    }
    assert.deepEqual(sd.emailBrandName({ company: 'Acme (YC X25)', list: 'yc' }), { name: 'Acme', source: 'company' })
    assert.equal(sd.emailBrandName({ company: 'acmeai', list: 'apollo' }), null, 'Apollo with no homepage name waits')
    assert.deepEqual(sd.emailBrandName({ company: 'acmeai', list: 'apollo', siteName: 'Acme AI' }), { name: 'Acme AI', source: 'homepage' })
    assert.deepEqual(sd.emailBrandName({ company: 'acmeai', list: 'apollo', override: 'ACME' }), { name: 'ACME', source: 'person' }, 'a name a person set wins')
    assert.equal(sd.emailBrandName({ company: 'acmeai', list: 'apollo', siteName: '' }), null, 'a read with no name still waits')
    assert.equal(sd.siteNameFrom({ title: 'Acme | AI agents for sales' }, 'acme.ai'), 'Acme')
    assert.equal(sd.siteNameFrom({ title: 'Home - Acme AI' }, 'acme-ai.com'), 'Acme AI')
    assert.equal(sd.siteNameFrom({ title: 'Acme: The AI SDR' }, 'acme.com'), 'Acme')
    assert.equal(sd.siteNameFrom({ title: 'AI agents for sales teams' }, 'acme.ai'), null, 'no part of the title matches the domain: no guess')
    assert.equal(sd.siteNameFrom({ og_site_name: 'Acme', title: 'x' }, 'getacme.io'), 'Acme')
    assert.equal(sd.siteNameFrom({ og_site_name: 'Home', title: 'Welcome' }, 'acme.io'), null, 'generic words are not names')
    assert.equal(sd.cleanEmailName('Acme https://acme.com'), null)
    assert.equal(sd.cleanEmailName('Acme \u2014 AI'), null)
    assert.equal(sd.replaceCompanyName('Tech creators for acmeai. For acmeai, acmeais', 'acmeai', 'Acme AI'), 'Tech creators for Acme AI. For Acme AI, acmeais')
    const srv = readFileSync(path.join(REPO_ROOT, 'src/lib/outreach/sending-server.ts'), 'utf8')
    assert.equal((srv.match(/wait\('needs_name_check'\)/g) ?? []).length, 3, 'follow-ups, next contacts and new brands all wait for a name')
    assert.ok(srv.includes('renderBrandFirst({ company: lead.display.name') && srv.includes('renderBrandFollowUp({ company: display.name'), 'emails use the display name')
    assert.ok(sd.QUEUE_WAIT_LABELS.needs_name_check)
    for (const role of ['decision_maker', 'marketing', 'partnerships']) {
      const e = sd.renderBrandFirst({ company: 'Acme', firstName: 'Sam', roleTag: role, line: 'I came across Acme.', creatorTypes: 'x', mailbox: { id: 'm', address: 'a@b.co', sender_first_name: 'Faizan', sender_title: 'Founder', signature: 'Faizan Islam' } })
      assert.ok(e.body.includes('\n\n' + sd.SHORTLIST_OFFER + '\n\n'), `shortlist offer in ${e.template}`)
    }
    assert.ok(readFileSync(path.join(REPO_ROOT, 'docs/outreach-templates.md'), 'utf8').split(sd.SHORTLIST_OFFER).length === 4, 'the offer in 4a, 4b and 4c of the templates doc')
    const mig = readFileSync(path.join(REPO_ROOT, 'supabase/outreach_email_name_migration.sql'), 'utf8')
    assert.ok(/ADD COLUMN IF NOT EXISTS site_name VARCHAR\(120\)/.test(mig))
  })

  await check('sending: creator follow-up (C2) once, 4 business days, same thread, fresh line by open request (niche only)', () => {
    const mb = { id: 'm1', address: 'faizan@getinfoishai.com', sender_first_name: 'Faizan', sender_title: 'founder', signature: 'Faizan Islam, Founder, Infoishai' }
    assert.equal(sd.creatorFreshLine('Developer Tools', true), 'Brands on Infoishai are looking for creators in Developer Tools right now.')
    assert.equal(sd.creatorFreshLine('Developer Tools', false), sd.CREATOR_FRESH_LINES.default)
    assert.equal(sd.creatorFreshLine('', true), sd.CREATOR_FRESH_LINES.default, 'no niche: the default line')
    assert.ok(!/brand ?name|\{company\}/i.test(sd.CREATOR_FRESH_LINES.open_request), 'the niche only, never the brand')
    const fu = sd.renderCreatorFollowUp({ firstName: 'Sam Lee', firstSubject: 'Paid collabs for Dev With Sam (Developer Tools brands)', freshLine: sd.creatorFreshLine('Developer Tools', true), mailbox: mb })
    assert.equal(fu.template, 'creator_followup_v1')
    assert.equal(fu.subject, 'Re: Paid collabs for Dev With Sam (Developer Tools brands)')
    assert.equal(fu.body, [
      'Hi Sam,',
      'Brands on Infoishai are looking for creators in Developer Tools right now.',
      'If paid deals with tech and AI brands interest you, reply with your rates or packages and your top 3 audience countries.',
      sd.CREATOR_FEE_LINE, `Best,\nFaizan Islam, Founder, Infoishai\n${sd.COMPANY_LINE}\n${sd.STOP_LINE}`,
    ].join('\n\n'))
    assert.deepEqual(sd.emailProblems(fu.subject, fu.body), [])
    assert.deepEqual(sd.emailProblems(fu.subject, fu.body.replace(sd.CREATOR_FRESH_LINES.open_request.replace('{niche}', 'Developer Tools'), sd.CREATOR_FRESH_LINES.default)), [])
    assert.equal(sd.renderCreatorFollowUp({ firstName: 'Sam', firstSubject: 'Re: x', freshLine: 'y', mailbox: mb }).subject, 'Re: x')
    const tpl = readFileSync(path.join(REPO_ROOT, 'docs/outreach-templates.md'), 'utf8')
    assert.ok(tpl.includes('If paid deals with tech and AI brands interest you, reply with your rates or packages and your top 3 audience countries.'))
    const sql = readFileSync(path.join(REPO_ROOT, 'supabase/outreach_creator_followup_migration.sql'), 'utf8').replace(/\r\n/g, '\n')
    assert.match(sql, /outreach_schema_version\(\) < 30/)
    assert.ok(!/SELECT 3\d \$fn\$/.test(sql), 'schema stays 30')
    assert.ok(sql.includes("o.stream = 'creator' AND o.kind = 'first' AND o.status = 'sent' AND o.bounced_at IS NULL"), 'sent, not bounced')
    assert.ok(sql.includes("c.status = 'contacted'"), 'stops on reply, opt-out, not interested, bounce')
    assert.ok(sql.includes('NOT outreach_creator_blocked(c.lead_id, c.profile_url_norm)'), 'stops on a block')
    assert.ok(sql.includes(">= 4"), '4 business days')
    assert.ok(sql.includes("f.first_send_id = o.id AND f.status <> 'cancelled'"), 'once only')
    assert.ok(sql.includes("r.status = 'open' AND c.niche = ANY (r.niches)"), 'open request by niche')
    assert.ok(/REVOKE ALL ON FUNCTION outreach_send_creator_due\(INTEGER\) FROM PUBLIC, anon, authenticated/.test(sql) && /TO service_role/.test(sql))
    const srv = readFileSync(path.join(REPO_ROOT, 'src/lib/outreach/sending-server.ts'), 'utf8')
    assert.ok(srv.includes("kind: 'follow_up', first_send_id: f.first_send_id") && srv.includes("stream: 'creator', creator_lead_id: f.creator_lead_id"), 'same thread, creator stream')
    assert.ok(srv.includes('const mb = byId.get(f.mailbox_id)'), 'same mailbox')
  })

  await check('step 3 rules: hype words only, opt-outs at once with no reply, 3 to 5 creators, creator asks, privacy at 24 months', async () => {
    const read = (f) => readFileSync(path.join(REPO_ROOT, f), 'utf8').replace(/\r\n/g, '\n')
    const values = await import(tsUrl('src/lib/seo/values.ts'))
    const playbook = read('docs/playbook.md')
    const line = playbook.split('\n').find((l) => l.startsWith('- Hype words:'))
    assert.ok(line, 'playbook has a Hype words line')
    const words = line.replace('- Hype words:', '').trim().replace(/\.$/, '').split(',').map((w) => w.trim())
    assert.deepEqual([...words].sort(), [...values.HYPE_WORDS].sort(), 'playbook hype words = HYPE_WORDS')
    for (const w of ['can', 'may', 'just', 'that', 'very', 'really', 'could', 'maybe']) {assert.ok(!values.HYPE_WORDS.includes(w), w)}
    assert.equal(values.HYPE_WORDS.length + values.EVERYDAY_WORDS.length, values.SITE_BANNED_WORDS.length, 'the two lists split the site list')
    const route = read('src/app/api/admin/outreach/approvals/route.ts')
    assert.match(route, /row\.type === 'opt_out' && caller\.agentName === 'outreach'[\s\S]*?applyApproval\(supabase, row, caller\.userId\)/, 'opt-outs apply on arrival')
    const t = read('docs/outreach-templates.md')
    assert.ok(!/Opt-out confirmation/i.test(t) && !/Done\. You won't get more emails/.test(t), 'no opt-out confirmation email')
    assert.ok(!/availability/i.test(t.slice(t.indexOf('## 1. Creator first email'), t.indexOf('## 4. Brand first emails'))), 'creator emails ask for no availability')
    assert.ok(!/screenshot/i.test(t), 'no screenshots asked')
    assert.ok(t.includes('- Your top 3 audience countries'))
    assert.ok(!/shortlist of 5\b/.test(t), 'brand emails offer 3 to 5')
    const privacy = read('src/app/privacy/page.tsx').replace(/\s+/g, ' ').replace(/&apos;/g, "'")
    assert.ok(privacy.includes('We keep outreach records for up to 24 months after the last contact, then delete them, except the do-not-contact entry'))
    assert.ok(privacy.includes("If we remove your record, we keep a one-way code of your email for up to 12 more months so we don't add you again by mistake."), 'fingerprint sentence')
    assert.ok(!/\b12 months after our last contact\b/.test(privacy), 'no 12-month retention left on the privacy page')
  })

  await check('sending: personal email domains blocked for brands; a creator\'s only with the page it was found on', () => {
    assert.equal(sd.brandEmailProblem('sara@gmail.com'), 'personal_email')
    assert.equal(sd.brandEmailProblem('sara@acme.com'), null)
    assert.equal(sd.creatorEmailProblem('kim@acme.tv', {}), null, 'own domain: fine')
    assert.equal(sd.creatorEmailProblem('kim@gmail.com', {}), 'personal_email_no_source')
    assert.equal(sd.creatorEmailProblem('kim@gmail.com', { email_found_on: 'about_page' }), 'personal_email_no_source', 'needs the page')
    assert.equal(sd.creatorEmailProblem('kim@gmail.com', { email_found_on: 'youtube_api', email_found_url: 'https://kim.tv/about' }), 'personal_email_no_source')
    assert.equal(sd.creatorEmailProblem('kim@gmail.com', { email_found_on: 'link_page', email_found_url: 'http://linktr.ee/kim' }), 'personal_email_no_source', 'https only')
    for (const on of sd.CREATOR_EMAIL_SOURCES) {
      assert.equal(sd.creatorEmailProblem('kim@gmail.com', { email_found_on: on, email_found_url: 'https://linktr.ee/kim' }), null, on)
    }
    assert.deepEqual([...sd.CREATOR_EMAIL_SOURCES], ['own_website', 'link_page', 'own_site_business_line', 'about_page', 'website'])
    assert.ok(sql.includes("IF p_send.stream = 'brand' AND outreach_personal_email_domain(v_dom) THEN RETURN 'personal_email'; END IF;"), 'SQL: brand only')
    assert.ok(sql.includes("coalesce(v_lead.extra ->> 'email_found_on', '') IN ('about_page', 'website', 'link_page')"), 'SQL: creator sources mirror')
    assert.ok(sql.includes("RETURN 'personal_email_no_source'"))
  })

  await check('sending SQL: every gate sits in the claim, results never resend, stops cancel unsent email', () => {
    for (const k of ["'send_paused'", 'outreach_send_bounce_gate(NULL)', 'outreach_send_window_ok(', 'p_first_touch_ok', 'outreach_send_blocker(v_s)',
      'outreach_send_mailbox_cap(', 'outreach_mailbox_limit(', "interval '3 minutes'", "interval '30 days'", "interval '7 days'", 'FOR UPDATE SKIP LOCKED',
      "status = 'unknown'", 'outreach_pending_drafts']) {
      assert.ok(sql.includes(k), `claim uses ${k}`)
    }
    for (const k of ["key_type = 'email' AND d.key_value = p_send.to_email_norm", 'outreach_key_hash(p_send.to_email_norm)', 'outreach_personal_email_domain(v_dom)', 'outreach_creator_blocked(']) {
      assert.ok(sql.includes(k), `blocker checks ${k}`)
    }
    assert.match(sql, /WHEN 'sponsors_creators' THEN 0 WHEN 'funding' THEN 1 WHEN 'launch' THEN 2 WHEN 'ai_saas_fit' THEN 3 WHEN 'yc' THEN 4/, 'line order')
    assert.match(sql, /s\.kind <> 'competitor_of'/)
    assert.match(sql, /NEW\.action IN \('replied', 'bounced', 'opted_out', 'not_interested', 'call_booked', 'won', 'signed_up'\)/)
    assert.match(sql, /IF v_s\.status = 'sent' AND p_outcome = 'sent' THEN/, 'a repeated result is a no-op')
    assert.match(sql, /outreach_fit_daily_cap/)
    assert.equal(sd.FIT_PAGES_PER_DAY, 40)
  })

  const mbx = (o = {}) => ({
    id: 'm1', address: 'faizan@trysend.co', sender_first_name: 'Faizan', sender_title: 'Founder', signature: 'Faizan Islam, Founder, Infoishai',
    is_active: true, send_enabled: true, send_paused_at: null, send_cap_brands: 5, send_cap_creators: 3,
    send_warmup_started_on: null, send_warmup_held_days: 0, dns_check: { ok: true }, ...o,
  })

  await check('sending: the gate before the first send (privacy, opt-out, signatures, claim checks)', () => {
    const none = sd.sendGate({}, [mbx()], true)
    assert.equal(none.ok, false)
    assert.deepEqual(none.items.filter((i) => !i.ok).map((i) => i.key), ['privacy_approved', 'opt_out_confirmed'])
    const signed = { privacy_approved: { by: 'u', at: '2027-01-04T10:00:00Z' }, opt_out_confirmed: { by: 'u', at: '2027-01-04T10:00:00Z' } }
    assert.equal(sd.sendGate(signed, [mbx()], true).ok, true)
    assert.equal(sd.sendGate(signed, [], true).ok, false, 'no sending mailbox')
    assert.equal(sd.sendGate(signed, [mbx({ signature: '' })], true).ok, false, 'a mailbox without a signature')
    assert.equal(sd.sendGate(signed, [mbx()], false).ok, false, 'before the migration')
    assert.deepEqual(sd.parseGate({ privacy_approved: { by: 'u', at: 'x' }, opt_out_confirmed: 'yes' }), { privacy_approved: { by: 'u', at: 'x' }, opt_out_confirmed: null })
  })

  await check('sending: a mailbox turns on only with DNS, identity and an allowed address; capacity and the mailbox pick', () => {
    assert.deepEqual(sd.mailboxEnableProblems(mbx()), [])
    assert.ok(sd.mailboxEnableProblems(mbx({ dns_check: null })).some((p) => /DNS/.test(p)))
    assert.ok(sd.mailboxEnableProblems(mbx({ address: 'faizan@infoishai.com' })).length > 0)
    assert.ok(sd.mailboxEnableProblems(mbx({ sender_title: null })).some((p) => /title/.test(p)))
    const today = '2027-01-04'
    // Never sent: warm-up week 1 = 2 brands + 1 creator.
    assert.deepEqual(sd.sendCapacity([mbx()], today), { brand: 2, creator: 1, total: 3 })
    // Week 3 = 5 + 3; paused and off mailboxes count 0.
    const a = mbx({ id: 'a', address: 'a@x.co', send_warmup_started_on: '2026-12-21' })
    const b = mbx({ id: 'b', address: 'b@x.co', send_warmup_started_on: '2026-12-21', send_paused_at: '2027-01-03T00:00:00Z' })
    const c = mbx({ id: 'c', address: 'c@x.co', send_warmup_started_on: '2026-12-21', send_enabled: false })
    assert.deepEqual(sd.sendCapacity([a, b, c], today), { brand: 5, creator: 3, total: 8 })
    const d = mbx({ id: 'd', address: 'd@x.co', send_warmup_started_on: '2026-12-21' })
    const load = new Map([['a', 4]])
    assert.equal(sd.pickMailbox([a, d], 'brand', today, load).id, 'd', 'the one with the most room')
    assert.equal(load.get('d'), 1)
    for (let i = 0; i < 3; i++) {sd.pickMailbox([a, d], 'brand', today, load)}
    assert.equal(load.get('a') + load.get('d'), 8)
    sd.pickMailbox([a, d], 'brand', today, load)
    sd.pickMailbox([a, d], 'brand', today, load)
    assert.equal(sd.pickMailbox([a, d], 'brand', today, load), null, 'no room left')
    assert.equal(sd.pickMailbox([b, c], 'brand', today, new Map()), null, 'paused / off mailboxes never picked')
  })

  await check('sending: the next person at a company carries its first-line signal (outreach_send_due)', () => {
    const due = sql.slice(sql.indexOf('FUNCTION outreach_send_due'), sql.indexOf('FUNCTION outreach_fit_check_add'))
    assert.match(due, /AS line,/)
    assert.match(due, /AS fit/)
    assert.match(due, /s\.kind <> 'competitor_of'/)
  })

}

async function discoveryChecks() {
  const dv = await import(tsUrl('src/lib/outreach/discovery.ts'))
  const rules = await import(tsUrl('src/lib/outreach/rules.ts'))
  const sd = await import(tsUrl('src/lib/outreach/sending.ts'))
  const read = (f) => readFileSync(path.join(REPO_ROOT, f), 'utf8').replace(/\r\n/g, '\n')
  const sql = read('supabase/outreach_discovery_migration.sql')
  const NICHES = ['AI & Machine Learning', 'Developer Tools', 'SaaS & Software']
  const TODAY = '2026-12-30'
  const fn = (name, next) => sql.slice(sql.indexOf(`FUNCTION ${name}(`), next ? sql.indexOf(`FUNCTION ${next}(`) : undefined)

  await check('discovery migration (schema 30): RLS, service_role only, needs 29, lists', () => {
    assert.match(sql, /SELECT 30 \$fn\$/)
    assert.match(sql, /outreach_schema_version\(\) < 29/)
    for (const t of ['discovery_candidates', 'creator_requests']) {
      assert.ok(sql.includes(`ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY;`), `${t} RLS`)
      assert.ok(sql.includes(`GRANT SELECT, INSERT, UPDATE, DELETE ON public.${t} TO service_role;`), `${t} grant`)
    }
    assert.ok(!/GRANT[^;]*\b(anon|authenticated)\b/.test(sql), 'never granted to anon / authenticated')
    assert.ok(!/\bUUID\b/.test(sql), 'ids are VARCHAR(255)')
    assert.ok(sql.includes("CHECK (list IN ('creators_new', 'creators_review', 'creators_cuto', 'manual'))"))
    assert.ok(sql.includes("CHECK (list IN ('yc', 'sponsor', 'apollo', 'cuto', 'manual'))"))
    assert.deepEqual([...rules.BRAND_LISTS], ['yc', 'sponsor', 'apollo', 'cuto', 'manual'])
    assert.deepEqual([...rules.CREATOR_LISTS], ['creators_new', 'creators_review', 'creators_cuto', 'manual'])
    assert.equal(rules.listFromSource('brand', dv.DISCOVERY_SOURCE), 'cuto')
    assert.equal(rules.listFromSource('creator', dv.DISCOVERY_SOURCE), 'creators_cuto')
    assert.equal(rules.listFromSource('creator', 'creators_new_x.csv'), 'creators_new', 'finder files unchanged')
    assert.ok(sql.includes("WHEN p_lead_type = 'brand' AND s LIKE 'cuto_discovery%' THEN 'cuto'"))
    assert.ok(sql.includes("WHEN p_lead_type = 'creator' AND s LIKE 'cuto_discovery%' THEN 'creators_cuto'"))
    assert.ok(sql.indexOf("s LIKE 'cuto_discovery%' THEN 'creators_cuto'") < sql.indexOf("s LIKE 'creators%' THEN 'creators_new'"), 'cuto before the creators prefix')
  })

  await check('discovery migration: replaced functions are copies of their latest versions', () => {
    const s29 = read('supabase/outreach_sending_migration.sql')
    const body = (src, name) => src.slice(src.indexOf(`CREATE OR REPLACE FUNCTION ${name}(`)).split('\n$fn$;')[0]
    assert.equal(body(sql, 'outreach_send_queue').replace("'sponsor', 'cuto', 'manual'", "'sponsor', 'manual'"), body(s29, 'outreach_send_queue'), 'send queue: only the cuto list added')
    const blk = (src) => src.slice(src.indexOf('CREATE OR REPLACE FUNCTION outreach_send_blocker(')).split('\n$$;')[0]
    const b30 = blk(sql)
    assert.ok(b30.includes("IN ('about_page', 'website', 'link_page', 'own_website', 'own_site_business_line')"), 'blocker takes every creator source')
    assert.deepEqual([...sd.CREATOR_EMAIL_SOURCES].sort(), ['about_page', 'link_page', 'own_site_business_line', 'own_website', 'website'])
    assert.ok(b30.includes("IF p_send.stream = 'brand' AND outreach_personal_email_domain(v_dom) THEN RETURN 'personal_email'; END IF;"))
    const lists = read('supabase/outreach_contacts_lists_migration.sql')
    const setList = (src) => src.slice(src.indexOf('CREATE OR REPLACE FUNCTION outreach_set_list(')).split('\n$$;')[0]
    assert.equal(setList(sql).replace("'creators_review', 'creators_cuto', 'manual'", "'creators_review', 'manual'").replace("'apollo', 'cuto', 'manual'", "'apollo', 'manual'"), setList(lists))
  })

  await check('discovery: platform hosts (Cuto never opens them) and channel URLs', () => {
    for (const u of ['https://www.youtube.com/@a', 'https://youtu.be/x', 'https://m.youtube.com/watch?v=1', 'https://instagram.com/a', 'https://www.tiktok.com/@a',
      'https://x.com/a', 'https://twitter.com/a', 'https://t.co/a', 'https://www.linkedin.com/in/a', 'https://lnkd.in/a']) {
      assert.equal(dv.isPlatformHost(u), true, u)
    }
    for (const u of ['https://linktr.ee/a', 'https://kim.tv/about', 'https://news.ycombinator.com/item?id=1', 'https://xbox.com', 'https://notx.com']) {
      assert.equal(dv.isPlatformHost(u), false, u)
    }
    const hosts = /outreach_norm_domain\(p_url\), ''\) ~\s*'([^']+)'/.exec(sql)?.[1]
    assert.equal(hosts, '(^|\\.)(youtube\\.com|youtu\\.be|instagram\\.com|instagr\\.am|tiktok\\.com|x\\.com|twitter\\.com|t\\.co|linkedin\\.com|lnkd\\.in)$', 'SQL mirrors isPlatformHost()')
    assert.equal(dv.channelPlatform('https://www.youtube.com/@fireship'), 'youtube')
    assert.equal(dv.channelPlatform('https://youtube.com/channel/UC123abc'), 'youtube')
    assert.equal(dv.channelPlatform('https://youtube.com/watch?v=abc'), null, 'a video is not a channel')
    assert.equal(dv.channelPlatform('https://youtu.be/abc'), null)
    assert.equal(dv.channelPlatform('https://www.tiktok.com/@kim'), 'tiktok')
    assert.equal(dv.channelPlatform('https://www.tiktok.com/@kim/video/1'), null)
    assert.equal(dv.channelPlatform('https://instagram.com/kim.codes'), 'instagram')
    assert.equal(dv.channelPlatform('https://instagram.com/p/xyz'), null)
    assert.equal(dv.channelPlatform('https://x.com/kim'), 'twitter')
    assert.equal(dv.channelPlatform('https://x.com/search'), null)
    assert.equal(dv.channelPlatform('https://www.linkedin.com/in/kim'), 'linkedin')
    assert.equal(dv.channelPlatform('https://www.linkedin.com/company/acme'), null)
    assert.equal(dv.channelPlatform('http://youtube.com/@kim'), null, 'https only')
  })

  await check('discovery: creator candidates (email only with its source page, never a phone, flags, big creator)', () => {
    const base = { channel_url: 'https://www.youtube.com/@kimcodes', niche: 'Developer Tools', why_fits: 'Weekly AI coding tool reviews, US audience.', source_url: 'https://kim.dev/about' }
    const ok = dv.validateCreatorCandidate(base, NICHES)
    assert.ok(ok.values, JSON.stringify(ok.errors))
    assert.equal(ok.values.platform, 'youtube')
    assert.equal(ok.values.big_creator, false)
    assert.equal(ok.values.email, null)
    assert.ok(dv.validateCreatorCandidate({ ...base, source_url: 'https://www.youtube.com/@kimcodes/about' }, NICHES).errors.source_url, 'source on YouTube refused')
    assert.ok(dv.validateCreatorCandidate({ ...base, source_url: 'https://x.com/kim/status/1' }, NICHES).errors.source_url, 'source on X refused')
    assert.ok(dv.validateCreatorCandidate({ ...base, channel_url: 'https://youtube.com/watch?v=1' }, NICHES).errors.channel_url)
    assert.ok(dv.validateCreatorCandidate({ ...base, niche: 'Cooking' }, NICHES).errors.niche)
    assert.ok(dv.validateCreatorCandidate({ ...base, email: 'kim@gmail.com' }, NICHES).errors.email_found_on, 'email needs where it was found')
    assert.ok(dv.validateCreatorCandidate({ ...base, email: 'kim@gmail.com', email_found_on: 'own_website' }, NICHES).errors.email_found_url)
    assert.ok(dv.validateCreatorCandidate({ ...base, email: 'kim@gmail.com', email_found_on: 'link_page', email_found_url: 'https://www.instagram.com/kim' }, NICHES).errors.email_found_url, 'never a platform page')
    assert.ok(dv.validateCreatorCandidate({ ...base, email: 'kim@gmail.com', email_found_on: 'youtube_about', email_found_url: 'https://kim.dev' }, NICHES).errors.email_found_on)
    const em = dv.validateCreatorCandidate({ ...base, email: 'kim@gmail.com', email_found_on: 'own_site_business_line', email_found_url: 'https://kim.dev/contact' }, NICHES)
    assert.ok(em.values, JSON.stringify(em.errors))
    assert.equal(em.values.email_found_on, 'own_site_business_line')
    assert.ok(dv.validateCreatorCandidate({ ...base, phone: '+1 555 123 4567' }, NICHES).errors.phone)
    assert.ok(dv.validateCreatorCandidate({ ...base, why_fits: 'Call +44 20 7946 0958 for rates' }, NICHES).errors.why_fits, 'no phone in text')
    assert.ok(dv.validateCreatorCandidate({ ...base, why_fits: 'Write to kim@kim.dev' }, NICHES).errors.why_fits, 'no email in text')
    assert.ok(dv.validateCreatorCandidate({ ...base, why_fits: 'Posted a review on 2026-12-12, 120000 subscribers' }, NICHES).values, 'a date is not a phone')
    const fl = dv.validateCreatorCandidate({ ...base, flags: ['comments look repetitive', 'no face'], big_creator: true }, NICHES)
    assert.equal(fl.values.flags, 'comments look repetitive; no face')
    assert.equal(fl.values.big_creator, true)
    assert.ok(dv.validateCreatorCandidate({ ...base, flags: 'x'.repeat(301) }, NICHES).errors.flags)
    assert.ok(dv.validateCreatorCandidate({ ...base, big_creator: 'yes' }, NICHES).errors.big_creator)
  })

  await check('discovery: brand candidates (no email, signal kinds, fit only from the own site, YC from the directory)', () => {
    const base = { company: 'Acme AI', domain: 'https://www.acme.ai/pricing', why_fits: 'AI coding assistant, launched in November.', source_url: 'https://techcrunch.com/acme' }
    const ok = dv.validateBrandCandidate(base, TODAY)
    assert.ok(ok.values, JSON.stringify(ok.errors))
    assert.equal(ok.values.domain, 'acme.ai')
    assert.equal(ok.values.signal, null)
    assert.ok(dv.validateBrandCandidate({ ...base, email: 'ceo@acme.ai' }, TODAY).errors.email, 'no emails on brand candidates')
    assert.ok(dv.validateBrandCandidate({ ...base, domain: 'linkedin.com' }, TODAY).errors.domain)
    assert.ok(dv.validateBrandCandidate({ ...base, source_url: 'https://www.linkedin.com/company/acme' }, TODAY).errors.source_url)
    const fund = dv.validateBrandCandidate({ ...base, signal: { kind: 'funding', source_url: 'https://techcrunch.com/acme', seen_on: TODAY, event_on: '2026-12-01', evidence: 'Acme raised a $4M seed', detail: { round: 'seed' } } }, TODAY)
    assert.ok(fund.values?.signal, JSON.stringify(fund.errors))
    assert.equal(fund.values.signal.kind, 'funding')
    assert.ok(dv.validateBrandCandidate({ ...base, signal: { kind: 'sponsors_creators', source_url: 'https://acme.ai', seen_on: TODAY, evidence: 'x' } }, TODAY).errors['signal.kind'])
    assert.ok(dv.validateBrandCandidate({ ...base, signal: { kind: 'competitor_of', source_url: 'https://acme.ai', seen_on: TODAY, evidence: 'x' } }, TODAY).errors['signal.kind'])
    assert.ok(dv.validateBrandCandidate({ ...base, signal: { kind: 'ai_saas_fit', source_url: 'https://techcrunch.com/acme', seen_on: TODAY, evidence: 'AI coding assistant', detail: { category: 'ai' } } }, TODAY).errors['signal.source_url'], 'fit from the own site only')
    assert.ok(dv.validateBrandCandidate({ ...base, signal: { kind: 'ai_saas_fit', source_url: 'https://app.acme.ai/', seen_on: TODAY, evidence: 'AI coding assistant', detail: { category: 'ai' } } }, TODAY).values?.signal)
    assert.ok(dv.validateBrandCandidate({ ...base, signal: { kind: 'yc', source_url: 'https://techcrunch.com/acme', seen_on: TODAY, evidence: 'YC W25' } }, TODAY).errors['signal.source_url'])
    assert.ok(dv.validateBrandCandidate({ ...base, signal: { kind: 'funding', source_url: 'https://x.com/acme/status/1', seen_on: TODAY, event_on: TODAY, evidence: 'raised' } }, TODAY).errors['signal.source_url'], 'never a platform page')
    assert.ok(dv.validateBrandCandidate({ ...base, signal: { kind: 'funding', source_url: 'https://techcrunch.com/acme', seen_on: TODAY, evidence: 'raised' } }, TODAY).errors['signal.event_on'], 'funding needs its date')
  })

  await check('discovery: the platform check (pass needs a real presenter, real views, the niche, a recent upload, a noted video)', () => {
    const base = { presenter_real: true, fake_engagement: false, niche_fit: true, last_upload_on: '2026-12-20', noted_video_url: 'https://www.youtube.com/watch?v=abc123', noted_video_title: 'I tried 5 AI coding tools', first_name: 'Kim' }
    const ok = dv.validatePass(base, 'youtube', TODAY)
    assert.ok(ok.values, JSON.stringify(ok.errors))
    assert.ok(dv.validatePass({ ...base, presenter_real: false }, 'youtube', TODAY).errors.presenter_real)
    assert.ok(dv.validatePass({ ...base, fake_engagement: true }, 'youtube', TODAY).errors.fake_engagement)
    assert.ok(dv.validatePass({ ...base, niche_fit: false }, 'youtube', TODAY).errors.niche_fit)
    assert.ok(dv.validatePass({ ...base, last_upload_on: '2026-11-30' }, 'youtube', TODAY).errors.last_upload_on, '30 days = inactive')
    assert.ok(dv.validatePass({ ...base, last_upload_on: '2026-12-01' }, 'youtube', TODAY).values, '29 days is fine')
    assert.ok(dv.validatePass({ ...base, noted_video_url: 'https://www.tiktok.com/@kim/video/1' }, 'youtube', TODAY).errors.noted_video_url, 'on the creator platform')
    assert.ok(dv.validatePass({ ...base, noted_video_url: 'https://www.youtube.com/@kim' }, 'youtube', TODAY).errors.noted_video_url, 'a video, not the channel')
    assert.ok(dv.validatePass({ ...base, noted_video_title: '' }, 'youtube', TODAY).errors.noted_video_title)
    assert.ok(dv.validatePass({ ...base, email: 'kim@gmail.com' }, 'youtube', TODAY).errors.email_found_on)
    assert.ok(dv.validatePass({ ...base, email: 'kim@gmail.com', email_found_on: 'about_page', email_found_url: 'https://kim.dev/about' }, 'youtube', TODAY).values)
    const sg = dv.validatePass({ ...base, sightings: [{ brand_name: 'Acme', brand_domain: 'acme.ai', content_url: 'https://www.youtube.com/watch?v=abc123', evidence_type: 'yt_paid_label' }] }, 'youtube', TODAY)
    assert.equal(sg.values.sightings[0].platform, 'youtube')
    assert.equal(sg.values.sightings[0].seen_on, TODAY)
    assert.ok(dv.validatePass({ ...base, sightings: [{ brand_name: 'Acme', brand_domain: 'acme', content_url: 'https://www.youtube.com/watch?v=1', evidence_type: 'nope' }] }, 'youtube', TODAY).errors['sightings.0.evidence_type'])
    assert.ok(dv.validateFail({ reason: 'other' }).errors.note, 'other needs a note')
    assert.equal(dv.validateFail({ reason: 'fake_engagement' }).values.reason, 'fake_engagement')
    assert.ok(dv.validateFail({ reason: 'bad' }).errors.reason)
  })

  await check('discovery: owner of a passed lead, the backup gate, outcomes for Cuto', () => {
    assert.deepEqual(dv.passOwner(false, 'u1', 'faizan'), { owner: 'u1', error: null }, 'the checker owns it')
    assert.deepEqual(dv.passOwner(true, 'u1', 'faizan'), { owner: 'faizan', error: null }, 'a big creator goes to Faizan')
    assert.ok(dv.passOwner(true, 'u1', null).error, 'refused until the big creator owner is set')
    assert.equal(dv.BACKUP_THRESHOLD, 20)
    assert.equal(dv.backupNeeded(19), true)
    assert.equal(dv.backupNeeded(20), false)
    assert.deepEqual(dv.DISCOVERY_CAP_PER_DAY, { creator: 50, brand: 50 })
    const o = (c, lead) => dv.candidateOutcome({ kind: 'creator', skip_reason: null, fail_reason: null, ...c }, lead)
    assert.deepEqual(o({ status: 'skipped', skip_reason: 'in_crm' }, null), { outcome: 'skipped', reason: 'in_crm' })
    assert.equal(o({ status: 'pending_check' }, null).outcome, 'pending')
    assert.deepEqual(o({ status: 'failed', fail_reason: 'fake_engagement' }, null), { outcome: 'failed', reason: 'fake_engagement' })
    assert.equal(o({ status: 'passed' }, { status: 'found', deleted_at: null }).outcome, 'passed')
    assert.equal(o({ status: 'passed' }, { status: 'contacted', deleted_at: null }).outcome, 'contacted')
    assert.equal(o({ status: 'passed' }, { status: 'replied', deleted_at: null }).outcome, 'replied')
    assert.equal(o({ status: 'passed' }, { status: 'not_interested', deleted_at: null }).outcome, 'not_a_fit')
    assert.equal(o({ status: 'passed' }, { status: 'found', deleted_at: '2026-12-01' }).outcome, 'removed')
    const b = (status, lead) => dv.candidateOutcome({ kind: 'brand', status, skip_reason: null, fail_reason: null }, lead)
    assert.equal(b('added', { status: 'found', deleted_at: null, fit_outcome: 'not_fit' }).outcome, 'not_a_fit')
    assert.equal(b('added', { status: 'found', deleted_at: null }).outcome, 'added')
    assert.equal(b('signal_added', { status: 'call_booked', deleted_at: null }).outcome, 'replied')
    const t = dv.feedbackTotals([
      { kind: 'creator', niche: 'Developer Tools', outcome: 'passed', reason: null },
      { kind: 'creator', niche: 'Developer Tools', outcome: 'failed', reason: 'fake_engagement' },
      { kind: 'creator', niche: 'Developer Tools', outcome: 'pending', reason: null },
      { kind: 'creator', niche: 'Developer Tools', outcome: 'skipped', reason: 'in_crm' },
      { kind: 'brand', niche: null, outcome: 'added', reason: null },
    ])
    assert.equal(t.by_kind.creator.passed, 1)
    assert.equal(t.reasons.creator['failed:fake_engagement'], 1)
    assert.equal(t.reasons.creator['skipped:in_crm'], 1)
    assert.deepEqual(t.niches, [{ niche: 'Developer Tools', checked: 2, passed: 1, pass_pct: 50 }], 'skipped and pending are not checked')
    assert.equal(t.by_kind.brand.added, 1)
  })

  await check('discovery: the backup gate route, the Import warning and the 12-month cleanup in the daily cron', () => {
    const gate = read('src/app/api/admin/outreach/discovery/backup/route.ts')
    assert.ok(gate.includes('backupNeeded(pending)') && gate.includes("caller.agentName !== 'creator_discovery'"))
    assert.ok(read('src/app/admin/outreach/import/page.tsx').includes('/api/admin/outreach/discovery/backup'))
    assert.ok(read('src/app/api/cron/daily-summary/route.ts').includes("rpc('outreach_discovery_retention')"))
  })

  await check('discovery 1.6 feedback: outcome per suggestion from the lead and the fit check, newest first, capped', () => {
    const base = { skip_reason: null, fail_reason: null, niche: 'Developer Tools', channel_url: null, domain: null, creator_lead_id: null, brand_lead_id: null }
    const f = dv.discoveryFeedback([
      { ...base, id: 'a', kind: 'creator', status: 'passed', channel_url: 'https://www.youtube.com/@a', creator_lead_id: 'C-0001', submitted_on: '2026-12-20' },
      { ...base, id: 'b', kind: 'brand', status: 'added', niche: null, domain: 'b.com', brand_lead_id: 'B-0001', submitted_on: '2026-12-22' },
      { ...base, id: 'c', kind: 'creator', status: 'skipped', skip_reason: 'in_crm', submitted_on: '2026-12-21' },
    ], new Map([['C-0001', { status: 'contacted', deleted_at: null }], ['B-0001', { status: 'found', deleted_at: null }]]), new Map([['B-0001', 'not_fit']]))
    assert.equal(f.days, 7)
    assert.deepEqual(f.items.map((i) => i.id), ['b', 'c', 'a'], 'newest first')
    assert.deepEqual(f.items.map((i) => i.outcome), ['not_a_fit', 'skipped', 'contacted'])
    assert.equal(f.items[0].ref, 'b.com')
    assert.equal(f.items[2].ref, 'https://www.youtube.com/@a')
    assert.equal(f.totals.by_kind.creator.contacted, 1)
    const many = Array.from({ length: 120 }, (_, i) => ({ ...base, id: `x${i}`, kind: 'creator', status: 'pending_check', submitted_on: '2026-12-20' }))
    const g = dv.discoveryFeedback(many, new Map(), new Map())
    assert.equal(g.total, 120)
    assert.equal(g.items.length, dv.FEEDBACK_ITEMS_MAX)
  })

  await check('discovery: creator requests (from a brief, niches or markets, 1 to 50)', () => {
    assert.ok(dv.validateRequest({ niches: ['Developer Tools'], countries: ['us'], needed: 5 }, NICHES).values?.countries.includes('US'))
    assert.ok(dv.validateRequest({ needed: 5 }, NICHES).errors.niches, 'a niche or a market')
    assert.ok(dv.validateRequest({ niches: ['Cooking'], needed: 5 }, NICHES).errors.niches)
    assert.ok(dv.validateRequest({ niches: ['Developer Tools'], needed: 0 }, NICHES).errors.needed)
    assert.ok(dv.validateRequest({ niches: ['Developer Tools'], platforms: ['facebook'], needed: 2 }, NICHES).errors.platforms)
    const r = dv.requestFromBrief({ platforms: ['youtube', 'twitter'], niches: ['Developer Tools'], countries: ['US', 'GB'], creators_wanted: 8 }, 3)
    assert.equal(r.needed, 3, 'only the missing creators')
    assert.deepEqual(r.countries, ['US', 'GB'])
    assert.equal(dv.requestFromBrief({ platforms: null, niches: null, countries: null, creators_wanted: null }).needed, 5)
  })

  await check('discovery SQL: every import check at submit, caps per key, claims, the email cleared on fail, 12-month retention', () => {
    const submit = fn('outreach_discovery_submit', 'outreach_discovery_claim')
    for (const r of dv.SKIP_REASONS) {assert.ok(submit.includes(`'${r}'`), `skip reason ${r} in SQL`)}
    for (const k of ["k.key_type = 'profile_url'", "d.key_type = 'profile_url'", "h.key_type = 'profile_url'", 'outreach_creator_blocked(NULL, v_url)',
      "k.key_type = 'email'", "h.key_type = 'email'", "d.key_type = 'domain' AND d.key_value = v_edom", "h.key_type = 'domain'", "interval '12 months'",
      "hashtext('discovery_cap:creator:'", "hashtext('discovery_cap:brand:'", "hashtext('brand_domain:' || v_dom)", "status <> 'skipped'",
      "'outreach_discovery_cap'", "'cuto_discovery'", "'cuto', p_user_id"]) {
      assert.ok(submit.includes(k), k)
    }
    assert.ok(submit.indexOf("hashtext('discovery_url:'") < submit.indexOf("hashtext('discovery_cap:creator:'"), 'lock order: url then cap')
    assert.ok(submit.includes("CASE WHEN v_skip IS NULL THEN v_email END"), 'a skipped row keeps no email')
    const pass = fn('outreach_discovery_pass', 'outreach_discovery_fail')
    assert.ok(pass.includes("'outreach_discovery_not_claimed'"))
    assert.ok(pass.includes("'cuto_discovery'"))
    assert.ok(pass.includes('outreach_brand_sighting_add(NULL'))
    assert.ok(pass.includes("'email_found_on', CASE WHEN v_email IS NOT NULL"))
    assert.ok(pass.includes("status = CASE WHEN found + 1 >= needed THEN 'filled'"))
    const fail = fn('outreach_discovery_fail', 'outreach_discovery_retention')
    assert.ok(fail.includes('email = NULL, email_norm = NULL'), 'the email goes on fail')
    assert.ok(fn('outreach_discovery_retention', 'outreach_send_blocker').includes("interval '12 months'"))
    assert.ok(sql.includes('creator_lead_id   VARCHAR(255) REFERENCES outreach_creators(lead_id) ON DELETE CASCADE'), 'erase and hard deletes take the candidate')
    for (const s of dv.CANDIDATE_EMAIL_SOURCES) {assert.ok(sql.includes(`'${s}'`), s)}
    for (const r of dv.FAIL_REASONS) {assert.ok(sql.includes(`'${r}'`), r)}
  })
}

await brandSignalsChecks()
await shortlistChecks()
await sendingChecks()
await discoveryChecks()
const args = process.argv.slice(2)
if (args.includes('--http')) {
  if (!args.includes('--confirm=outreach-check')) {
    console.log('\n--http writes data. Re-run with --http --confirm=outreach-check to go ahead.')
    process.exit(1)
  }
  // A section that throws stops the run, but the test data still goes.
  let crashed = null
  try {
    await httpChecks()
    await assignmentHttpChecks()
    await claimHttpChecks()
    await importOwnerHttpChecks()
    await purgeHttpChecks()
    await retentionV2HttpChecks()
    await fingerprintHttpChecks()
    await importBatchesHttpChecks()
    await partnersHttpChecks()
    await teamPromotionHttpChecks()
    await agentHttpChecks()
    await retentionSafetyHttpChecks()
    await brandContactsHttpChecks()
  } catch (err) {
    crashed = err
    failCount += 1
    console.log(`FAIL  the run stopped early\n      ${err instanceof Error ? err.message.split('\n').join('\n      ') : String(err)}`)
  } finally {
    await deleteTestData()
    await deleteTestDnc()
  }
  if (crashed) {console.log('      (the remaining sections did not run)')}
}

// Every lead and partner this script makes has source 'outreach-check'.
// One call deletes all of them for good (this run's and any left by an
// earlier run that stopped early): their Database entries, rates and partner
// links first, then the rows themselves (POST /retention cleanup_test,
// super admin, outreach_youtube_hourly_migration.sql).
async function deleteTestData() {
  const fileEnv = { ...loadEnvFile(path.join(REPO_ROOT, '.env.local')), ...loadEnvFile(path.join(REPO_ROOT, '.env.test.local')) }
  const getEnv = (k) => process.env[k] ?? fileEnv[k] ?? ''
  const BASE_URL = getEnv('BASE_URL') || 'http://localhost:3000'
  const SUPER = getEnv('SUPER_ADMIN_TOKEN')
  if (!SUPER) {console.log('\nTest data NOT deleted: SUPER_ADMIN_TOKEN is not set.'); return}
  try {
    const res = await fetch(`${BASE_URL}/api/admin/outreach/retention`, {
      method: 'POST', headers: { Cookie: `auth_token=${SUPER}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'cleanup_test', confirm: 'outreach-check' }),
    })
    const json = await res.json().catch(() => null)
    if (res.status === 409) {console.log('\nTest data NOT deleted: run supabase/outreach_youtube_hourly_migration.sql first.'); return}
    if (res.status !== 200) {
      failCount += 1
      console.log(`FAIL  delete the test data\n      ${res.status} ${JSON.stringify(json)}`)
      return
    }
    const d = json.deleted
    console.log(`\nTest data deleted for good: ${d.creators} creators, ${d.brands} brands, ${d.contacts} contacts, ${d.partners} partners, ${d.mailboxes ?? 0} mailboxes (${json.prepared.database_entries_removed} Database entries with ${json.found.rates ?? '?'} rates, ${json.prepared.partner_links_removed} partner links)${json.kept_needs_review ? `; ${json.kept_needs_review} kept` : ''}.`)
    if (json.kept_needs_review) {failCount += 1; console.log('FAIL  some test data was kept (Database entry or partner link left)')}
  } catch (err) {
    failCount += 1
    console.log(`FAIL  delete the test data\n      ${err instanceof Error ? err.message : String(err)}`)
  }
}


// DNC entries this script made: the per-section finally blocks delete the
// ones they added, but opt-out / bounce actions on test leads add their own
// and a killed run never reaches finally. Every test value carries a run tag
// (`oc1797…`, `oib1797…`, …: a section prefix and Date.now()) and ends in a
// reserved test domain (.example / .invalid), which no real address can, so
// this sweep removes exactly those, from this run and any earlier one.
async function deleteTestDnc() {
  const TEST_DNC_VALUE = /(^|[@./])(oc|oa|ocl|oio|opg|orv|ofp|oib|opt|ors|obc|agentcheck)\d{13}.*\.(example|invalid)(\/.*)?$/
  const fileEnv = { ...loadEnvFile(path.join(REPO_ROOT, '.env.local')), ...loadEnvFile(path.join(REPO_ROOT, '.env.test.local')) }
  const getEnv = (k) => process.env[k] ?? fileEnv[k] ?? ''
  const BASE_URL = getEnv('BASE_URL') || 'http://localhost:3000'
  const SUPER = getEnv('SUPER_ADMIN_TOKEN')
  if (!SUPER) {console.log('Test DNC entries NOT deleted: SUPER_ADMIN_TOKEN is not set.'); return}
  const call = async (method, urlPath, body) => {
    const res = await fetch(`${BASE_URL}${urlPath}`, {
      method, headers: { Cookie: `auth_token=${SUPER}`, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    })
    return { status: res.status, json: await res.json().catch(() => null) }
  }
  try {
    const found = new Map()
    for (const q of ['.example', '.invalid']) {
      for (let offset = 0; offset < 5000; offset += 200) {
        const r = await call('GET', `/api/admin/outreach/dnc?q=${encodeURIComponent(q)}&limit=200&offset=${offset}`)
        if (r.status !== 200) {throw new Error(`GET /dnc returned ${r.status}`)}
        for (const e of r.json.entries) {if (TEST_DNC_VALUE.test(e.key_value)) {found.set(e.id, e.key_value)}}
        if (r.json.entries.length < 200) {break}
      }
    }
    let deleted = 0
    for (const [id, value] of found) {
      const d = await call('DELETE', `/api/admin/outreach/dnc/${id}`, { reason: 'outreach-check cleanup' })
      if (d.status === 200) {deleted += 1} else {console.log(`      DNC entry ${value} not deleted (${d.status})`)}
    }
    console.log(`Test DNC entries deleted: ${deleted} of ${found.size}.`)
    if (deleted < found.size) {failCount += 1; console.log('FAIL  some test DNC entries were left')}
  } catch (err) {
    failCount += 1
    console.log(`FAIL  delete the test DNC entries\n      ${err instanceof Error ? err.message : String(err)}`)
  }
}

console.log(`\n${passCount} passed, ${failCount} failed, ${skipCount} skipped`)
process.exit(failCount > 0 ? 1 : 0)
