#!/usr/bin/env node
// Agent 1 (posting) checks. Plain Node, no dependencies, writes nothing.
//
//   node scripts/posting-check.mjs      (npm run test:posting)
//
// Pure-logic checks on src/lib/posts/rules.ts, which the app and
// agents/posting share: the banned-words, dash, pricing and link checks,
// the "approved to name" rule, the week plan, the Product Hunt track and
// the queue room. Needs Node 22.18+ or 23.6+ (built-in TypeScript type
// stripping).

import { readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import assert from 'node:assert/strict'

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.join(SCRIPT_DIR, '..')
const tsUrl = (rel) => path.join(REPO_ROOT, rel).replace(/\\/g, '/').replace(/^([A-Za-z]):/, 'file:///$1:')
const r = await import(tsUrl('src/lib/posts/rules.ts'))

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

// A clean personal post: no banned words, no dashes, about 70 words.
const CLEAN = [
  'Last week we added a new search filter to the Infoishai creator list.',
  'Brands now pick a country first, then a niche, and see creators who fit both.',
  'I built it after three brand calls in a row asked for US creators in AI tools.',
  'Small change, big time saver for them.',
  'Next up: better profile pages for creators, so brands read the right numbers first.',
  'If you run creator deals, what filter do you want next?',
].join(' ')

const COMPANY = 'New on Infoishai: brands filter creators by country and niche at once. Pick the US, pick AI tools, and the list shows creators who match both. Try it at infoishai.com/creators.'

await check('writing: a clean post passes on both channels', () => {
  const p = r.checkPostText(CLEAN, 'linkedin_personal')
  assert.deepEqual(p.problems, [])
  assert.equal(p.ok, true)
  assert.deepEqual(r.checkPostText(COMPANY, 'linkedin_company').problems, [])
})

await check('writing: every playbook banned word is refused, whole words and phrases, any case', () => {
  for (const w of ['can', 'may', 'just', 'that', 'very', 'Really', 'DELVE', 'game-changer', 'shed light', 'in a world where', 'cutting-edge', 'ever-evolving', 'boost', 'unlock']) {
    const res = r.checkPostText(`${CLEAN} We ${w} this.`, 'linkedin_personal')
    assert.equal(res.ok, false, w)
    assert.ok(res.problems.some((p) => p.startsWith('banned words') && p.includes(w.toLowerCase())), `${w}: ${res.problems.join('; ')}`)
  }
  // The playbook list and the site list are the same list.
  const playbook = readFileSync(path.join(REPO_ROOT, 'docs/playbook.md'), 'utf8')
  const line = playbook.split('\n').find((l) => l.startsWith('- Banned words:'))
  const words = line.trim().replace('- Banned words:', '').replace(/\.$/, '').split(',').map((w) => w.trim())
  assert.deepEqual([...r.POST_BANNED_WORDS].sort(), [...words].sort())
})

await check('writing: banned words inside other words and negative contractions pass', () => {
  for (const ok of ['candid', 'cannot', 'mayor', 'justice', 'thats', 'boosters']) {
    assert.deepEqual(r.bannedInPost(`We met a ${ok} founder.`), [], ok)
  }
  assert.deepEqual(r.bannedInPost("You can't skip this. We won't. Don't."), [])
  assert.deepEqual(r.bannedInPost('You can’t skip this.'), [])
  assert.deepEqual(r.bannedInPost('You can skip this.'), ['can'])
})

await check('writing: em dashes, en dashes and spaced hyphens are refused; hyphenated words and lists pass', () => {
  assert.equal(r.hasDash('We shipped it \u2014 finally.'), true)
  assert.equal(r.hasDash('Weeks 1\u20132.'), true)
  assert.equal(r.hasDash('We shipped it - finally.'), true)
  assert.equal(r.hasDash('We shipped it -- finally.'), true)
  assert.equal(r.hasDash('A self-serve, follow-up tool.'), false)
  assert.equal(r.hasDash('Three things:\n- search\n- filters\n- profiles'), false)
  const res = r.checkPostText(`${CLEAN} One more thing \u2014 thanks.`, 'linkedin_personal')
  assert.ok(res.problems.some((p) => p.includes('dashes')))
})

await check('pricing: the approved lines pass, anything else about us is refused', () => {
  const okLines = [
    'Free marketplace for brands and creators. Managed campaigns have a 10% fee.',
    'When Infoishai runs a campaign for you, brands pay a 10% fee ($100 minimum) and creators pay 10% of their fee.',
    'The Infoishai marketplace is free for brands and creators.',
  ]
  for (const l of okLines) {assert.deepEqual(r.pricingProblems(l), [], l)}
  const bad = [
    ['Infoishai has no platform fees.', 'no_platform_fees'],
    ['We hold your money in escrow until the post goes live.', 'escrow'],
    ['We take a 15% fee on managed campaigns.', 'fee_percent'],
    ['Our managed campaigns have a $50 minimum.', 'fee_minimum'],
    ['Infoishai charges no fees at all.', 'no_fees_claim'],
    ['Our managed service is fee-free this month.', 'no_fees_claim'],
    ['We run campaigns commission-free.', 'no_fees_claim'],
  ]
  for (const [text, rule] of bad) {
    const hits = r.pricingProblems(text)
    assert.ok(hits.some((h) => h.rule === rule), `${text}: ${JSON.stringify(hits)}`)
  }
  // Other platforms' fees are not ours.
  assert.deepEqual(r.pricingProblems('Some agencies take a 30% fee.'), [])
  const res = r.checkPostText(`${CLEAN} Infoishai has no platform fees.`, 'linkedin_personal')
  assert.ok(res.problems.some((p) => p.startsWith('pricing wording (no_platform_fees)')))
})

await check('writing: links only to infoishai.com (and producthunt.com on the launch track)', () => {
  assert.ok(r.checkPostText(`${CLEAN} See example.com/x.`, 'linkedin_personal').problems.some((p) => p.startsWith('link not allowed')))
  assert.deepEqual(r.checkPostText(`${CLEAN} See https://infoishai.com/creators.`, 'linkedin_personal').problems, [])
  const ph = `${CLEAN} Find us at https://www.producthunt.com/products/infoishai today.`
  assert.ok(r.checkPostText(ph, 'linkedin_personal', 'regular').problems.some((p) => p.startsWith('link not allowed')))
  assert.deepEqual(r.checkPostText(ph, 'linkedin_personal', 'product_hunt').problems, [])
})

await check('writing: length, hashtags, emoji and @mentions', () => {
  assert.ok(r.checkPostText('Too short.', 'linkedin_personal').problems.some((p) => p.includes('words')))
  assert.ok(r.checkPostText(`${CLEAN} ${CLEAN} ${CLEAN} ${CLEAN} ${CLEAN}`, 'linkedin_personal').problems.some((p) => p.includes('words')))
  assert.ok(r.checkPostText(`${CLEAN} #a #b #c #d`, 'linkedin_personal').problems.some((p) => p.includes('hashtags')))
  assert.deepEqual(r.checkPostText(`${CLEAN} #creators #b2b`, 'linkedin_personal').problems, [])
  assert.ok(r.checkPostText(`${CLEAN} 🚀🚀🚀🚀`, 'linkedin_personal').problems.some((p) => p.includes('emoji')))
  assert.ok(r.checkPostText(`${CLEAN} Thanks @someone.`, 'linkedin_personal').problems.some((p) => p.includes('@mentions')))
  assert.deepEqual(r.checkPostText(`${CLEAN} Write to hello@infoishai.com.`, 'linkedin_personal').problems, [])
})

const KNOWN = [
  { name: 'YouMind', kind: 'brand', ref: 'B-0001' },
  { name: 'Astra Security', kind: 'brand', ref: 'B-0002' },
  { name: 'astra.dev', kind: 'brand', ref: 'B-0002' },
  { name: 'Tech With Sara', kind: 'creator', ref: 'C-0001' },
  { name: 'Ali', kind: 'creator', ref: 'C-0002' },
  { name: 'Al', kind: 'creator', ref: 'C-0003' }, // too short to match
  { name: 'Faizan Islam', kind: 'person' }, // our own name, never refused
  { name: 'Labs', kind: 'brand' }, // a plain word
  { name: 'Jane Doe', kind: 'partner', ref: 'P-0001' },
]

await check('names: an unapproved creator, brand or partner is refused', () => {
  const hits = r.unapprovedNames('This week YouMind and Tech With Sara signed. Jane Doe helped.', KNOWN, [])
  assert.deepEqual(hits.map((h) => h.name).sort(), ['Jane Doe', 'Tech With Sara', 'YouMind'])
  assert.ok(r.nameProblems(hits).every((p) => p.startsWith('names a ') && !p.includes('B-0001')))
})

await check('names: approved names pass, by name or alias, any case and punctuation', () => {
  const approved = [{ name: 'YouMind', aliases: [] }, { name: 'Tech With Sara', aliases: ['Sara'] }]
  assert.deepEqual(r.unapprovedNames("youmind's team and TECH-WITH-SARA said yes.", KNOWN, approved), [])
  assert.deepEqual(r.unapprovedNames('Sara said yes.', [...KNOWN, { name: 'Sara', kind: 'creator' }], approved), [])
})

await check('names: revoked names are refused (only active approvals are passed in)', () => {
  // The server passes only rows with revoked_at null; a revoked row is simply absent.
  const active = [{ name: 'Tech With Sara' }]
  const hits = r.unapprovedNames('YouMind and Tech With Sara.', KNOWN, active)
  assert.deepEqual(hits.map((h) => h.name), ['YouMind'])
})

await check('names: whole words only, domains by their first label, short names and our own names skipped', () => {
  assert.deepEqual(r.unapprovedNames('Our youminds and alias tests passed.', KNOWN, []), [])
  assert.deepEqual(r.unapprovedNames('Faizan Islam here, from Infoishai. Labs are fun. Al said hi.', KNOWN, []), [])
  assert.deepEqual(r.unapprovedNames('Ali joined.', KNOWN, []).map((h) => h.name), ['Ali'])
  // "astra.dev" → "astra": a post saying "Astra" is caught by the domain too.
  assert.deepEqual(r.unapprovedNames('We pitched Astra last week.', KNOWN, []).map((h) => h.matched), ['astra'])
  assert.deepEqual(r.unapprovedNames('We pitched Astra Security last week.', KNOWN, []).map((h) => h.matched).sort(), ['astra', 'astra security'])
  // Approving the brand name with its short form clears both.
  assert.deepEqual(r.unapprovedNames('We pitched Astra Security last week.', KNOWN, [{ name: 'Astra Security', aliases: ['Astra'] }]), [])
  assert.ok(r.nameForms('https://www.Acme.io/about').includes('acme'))
  assert.ok(r.nameForms('acme.io').includes('acme'))
  assert.deepEqual(r.nameForms('ab.io'), ['ab io'])
})

await check('facts: unknown fact ids are found', () => {
  const facts = [{ id: 'count:creators', kind: 'count', text: '412 creators', source: 'db' }]
  assert.deepEqual(r.unknownFactRefs(['count:creators', 'note:wins'], facts), ['note:wins'])
})

await check('week: Sunday run drafts the next Monday to Sunday, Karachi time', () => {
  // Sunday 2027-01-03 18:00 PKT = 13:00 UTC.
  const now = new Date('2027-01-03T13:00:00Z')
  assert.equal(r.nextWeekOf(now), '2027-01-04')
  assert.equal(r.currentWeekOf(now), '2026-12-28')
  // 23:30 UTC on Sunday is already Monday in Karachi.
  assert.equal(r.currentWeekOf(new Date('2027-01-03T23:30:00Z')), '2027-01-04')
  assert.equal(r.isMonday('2027-01-04'), true)
  assert.equal(r.isMonday('2027-01-05'), false)
  assert.equal(r.karachiAt('2027-01-04', '18:00'), '2027-01-04T18:00:00+05:00')
})

await check('plan: regular week = 4 personal (opinion only with a topic) and 2 company', () => {
  const full = r.planWeek({ weekOf: '2027-01-04', launchDate: null, hasOpinionTopic: true, hasPublicShipped: true })
  assert.deepEqual(full.map((p) => p.slot), ['build_in_public', 'lesson', 'how_to', 'opinion', 'product_update', 'tip'])
  assert.equal(full.filter((p) => p.channel === 'linkedin_personal').length, 4)
  assert.equal(full.filter((p) => p.channel === 'linkedin_company').length, 2)
  assert.equal(full[0].suggested_at, '2027-01-04T18:00:00+05:00')
  const noTopic = r.planWeek({ weekOf: '2027-01-04', launchDate: null, hasOpinionTopic: false, hasPublicShipped: false })
  assert.deepEqual(noTopic.map((p) => p.slot), ['build_in_public', 'lesson', 'how_to', 'tip_2', 'tip'])
  assert.equal(r.channelOfSlot('tip_2'), 'linkedin_company')
  for (const p of full) {assert.equal(r.channelOfSlot(p.slot), p.channel)}
})

await check('plan: Product Hunt posts come first and replace regular ones, never over the weekly count', () => {
  // Launch Tuesday 2027-01-19. Week of 01-04: teaser_1 (-12 = 01-07). Week of 01-11: teaser_2 (-6 = 01-13).
  // Week of 01-18: launching (01-17 is the week before), launch day x2 (01-19), thanks (01-20).
  const w1 = r.planWeek({ weekOf: '2027-01-04', launchDate: '2027-01-19', hasOpinionTopic: true, hasPublicShipped: true })
  assert.equal(w1[0].slot, 'ph_teaser_1')
  assert.equal(w1.filter((p) => p.channel === 'linkedin_personal').length, 4)
  assert.ok(!w1.some((p) => p.slot === 'opinion'))
  const w2 = r.planWeek({ weekOf: '2027-01-11', launchDate: '2027-01-19', hasOpinionTopic: false, hasPublicShipped: true })
  assert.deepEqual(w2.map((p) => p.slot), ['ph_teaser_2', 'ph_launching', 'build_in_public', 'lesson', 'how_to', 'product_update'])
  const w3 = r.planWeek({ weekOf: '2027-01-18', launchDate: '2027-01-19', hasOpinionTopic: true, hasPublicShipped: true })
  assert.deepEqual(w3.slice(0, 3).map((p) => p.slot), ['ph_launch_day', 'ph_launch_day_company', 'ph_thanks'])
  assert.equal(w3.find((p) => p.slot === 'ph_launch_day').suggested_at, '2027-01-19T14:00:00+05:00')
  for (const w of [w1, w2, w3]) {
    assert.ok(w.filter((p) => p.channel === 'linkedin_personal').length <= 4)
    assert.ok(w.filter((p) => p.channel === 'linkedin_company').length <= 2)
  }
  // No launch date (the default) = no Product Hunt track.
  assert.ok(!r.planWeek({ weekOf: '2027-01-18', launchDate: null, hasOpinionTopic: true, hasPublicShipped: true }).some((p) => p.track === 'product_hunt'))
  assert.equal(r.inLaunchWindow('2027-01-05', '2027-01-19'), true)
  assert.equal(r.inLaunchWindow('2027-01-04', '2027-01-19'), false)
  assert.equal(r.inLaunchWindow('2027-01-20', '2027-01-19'), true)
  assert.equal(r.inLaunchWindow('2027-01-21', '2027-01-19'), false)
})

await check('queue: at most 6 pending post drafts; a full queue drafts nothing; drafted slots are skipped', () => {
  const plan = r.planWeek({ weekOf: '2027-01-04', launchDate: null, hasOpinionTopic: true, hasPublicShipped: true })
  assert.equal(r.QUEUE_CAP_POST_DRAFTS, 6)
  assert.equal(r.slotsToDraft(plan, [], 0).length, 6)
  assert.deepEqual(r.slotsToDraft(plan, [], 6), [])
  assert.deepEqual(r.slotsToDraft(plan, [], 9), [])
  assert.deepEqual(r.slotsToDraft(plan, [], 4).map((p) => p.slot), ['build_in_public', 'lesson'])
  assert.deepEqual(r.slotsToDraft(plan, ['linkedin_personal:build_in_public'], 4).map((p) => p.slot), ['lesson', 'how_to'])
  assert.equal(r.queueRoom(2), 4)
})

await check('mark posted: only https LinkedIn post URLs', () => {
  for (const ok of ['https://www.linkedin.com/posts/faizan_abc-activity-123', 'https://www.linkedin.com/feed/update/urn:li:activity:123/', 'https://linkedin.com/pulse/x', 'https://www.linkedin.com/company/infoishai/posts/']) {
    assert.equal(r.isLinkedInPostUrl(ok), true, ok)
  }
  for (const bad of ['http://www.linkedin.com/posts/x', 'https://evil.com/posts/x', 'https://www.linkedin.com/in/faizan', 'javascript:alert(1)', 'linkedin.com/posts/x']) {
    assert.equal(r.isLinkedInPostUrl(bad), false, bad)
  }
})

await check('cuto: posts section lists what to post today, no text, counts per week', () => {
  const rows = [
    { id: 'a', channel: 'linkedin_personal', slot: 'lesson', status: 'approved', suggested_at: '2027-01-06T13:00:00Z', week_of: '2027-01-04' },
    { id: 'b', channel: 'linkedin_company', slot: 'tip', status: 'approved', suggested_at: '2027-01-05T14:00:00Z', week_of: '2027-01-04' },
    { id: 'c', channel: 'linkedin_personal', slot: 'how_to', status: 'approved', suggested_at: '2027-01-07T13:00:00Z', week_of: '2027-01-04' },
    { id: 'd', channel: 'linkedin_personal', slot: 'build_in_public', status: 'posted', suggested_at: '2027-01-04T13:00:00Z', week_of: '2027-01-04' },
    { id: 'e', channel: 'linkedin_personal', slot: 'build_in_public', status: 'posted', suggested_at: '2026-12-28T13:00:00Z', week_of: '2026-12-28' },
    { id: 'f', channel: 'linkedin_company', slot: 'product_update', status: 'pending', suggested_at: '2027-01-08T14:00:00Z', week_of: '2027-01-04' },
    { id: 'g', channel: 'linkedin_personal', slot: 'opinion', status: 'redo', suggested_at: '2027-01-08T13:00:00Z', week_of: '2027-01-04' },
  ]
  const s = r.cutoPostsSection(rows, '2027-01-06', null, 'https://x.test')
  assert.deepEqual(s.to_post.map((p) => p.id), ['b', 'a'])
  assert.deepEqual(s.to_post.map((p) => p.overdue), [true, false])
  assert.equal(s.pending, 1)
  assert.equal(s.redo, 1)
  assert.equal(s.approved_not_posted, 3)
  assert.deepEqual(s.posted_this_week, { linkedin_personal: 1, linkedin_company: 0 })
  assert.equal(s.launch, null)
  assert.equal(s.admin_link, 'https://x.test/admin/posts')
  assert.ok(!JSON.stringify(s).includes('"text"'))
  // 18:00Z on the 5th = 23:00 PKT, still the 5th in Karachi.
  const late = r.cutoPostsSection([{ ...rows[0], suggested_at: '2027-01-05T18:00:00Z' }], '2027-01-05', null, '')
  assert.equal(late.to_post.length, 1)
  const l = r.cutoPostsSection([], '2027-01-06', '2027-01-15', '')
  assert.deepEqual(l.launch, { date: '2027-01-15', days_to_launch: 9, launch_track_on: true })
  assert.equal(r.cutoPostsSection([], '2027-01-06', '2027-02-15', '').launch.launch_track_on, false)
})

await check('key: the posting agent drafts and asks, nothing else', async () => {
  const access = await import(tsUrl('src/lib/agent-access.ts'))
  const scopes = access.DEFAULT_AGENT_SCOPES.posting
  assert.deepEqual([...scopes], ['posts:draft', 'approvals:write', 'runs:write'])
  assert.ok(access.AGENT_API_PREFIXES.includes('/api/admin/posts'))
  const can = (m, p) => access.scopeAllows(scopes, m, p)
  assert.equal(can('GET', '/api/admin/posts/context'), true)
  assert.equal(can('GET', '/api/admin/posts/redos'), true)
  assert.equal(can('POST', '/api/admin/posts/drafts'), true)
  assert.equal(can('POST', '/api/admin/posts/drafts/abc-123/redo'), true)
  assert.equal(can('POST', '/api/admin/outreach/approvals'), true)
  assert.equal(can('POST', '/api/admin/outreach/agent-runs/costs/reserve'), true)
  // Never: mark posted, the admin list, notes, names, settings, batch approve, decisions, leads.
  for (const [m, p] of [['POST', '/api/admin/posts/drafts/abc/posted'], ['GET', '/api/admin/posts/drafts'], ['PUT', '/api/admin/posts/notes'],
    ['POST', '/api/admin/posts/names'], ['PATCH', '/api/admin/posts/settings'], ['POST', '/api/admin/posts/approve-batch'],
    ['POST', '/api/admin/posts/shipped/sync'], ['PATCH', '/api/admin/outreach/approvals/x'], ['GET', '/api/admin/outreach/leads/creators']]) {
    assert.equal(can(m, p), false, `${m} ${p}`)
  }
})

await check('queue: post drafts have their own cap and never count toward the 25', async () => {
  const queue = await import(tsUrl('src/lib/queue/rules.ts'))
  const item = { type: 'post_draft', agent: 'posting', priority: 'normal', lead_type: null }
  assert.equal(queue.queueKind(item), 'post_draft')
  assert.equal(queue.generationAllowed(item, { actionable: 40, creator_replies: 0 }).ok, true)
  assert.equal(queue.QUEUE_CAPS.post_drafts, r.QUEUE_CAP_POST_DRAFTS)
  const lines = queue.queueLines({ pending: { actionable: 0, creator_replies: 0, seo_tier1: 0, seo_briefs: 0, blog_drafts: 0, seed_pending: 0, post_drafts: 6 }, caps: queue.QUEUE_CAPS, last_24h: { expired: 0, deferred: 0, stale_low_value: 0, superseded: 0 } })
  assert.ok(lines.some((l) => l.startsWith('Queue full: Post drafts 6 of 6')))
})

await check('migration: tables, RLS, grants, the post_draft type and the posting lane', () => {
  const sql = readFileSync(path.join(REPO_ROOT, 'supabase/posting_agent_migration.sql'), 'utf8')
  for (const t of ['post_drafts', 'post_weekly_notes', 'post_shipped_items', 'post_name_approvals']) {
    assert.ok(sql.includes(`CREATE TABLE IF NOT EXISTS ${t}`), t)
    assert.ok(sql.includes(`ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY;`), `${t} RLS`)
    assert.ok(sql.includes(`GRANT SELECT, INSERT, UPDATE, DELETE ON public.${t} TO service_role;`), `${t} grant`)
  }
  assert.ok(!/GRANT[^;]*TO[^;]*(anon|authenticated)/.test(sql))
  assert.ok(!/\bUUID\b/.test(sql.replace(/gen_random_uuid\(\)/g, '')), 'ids are VARCHAR(255)')
  assert.ok(sql.includes("'blog_draft', 'post_draft'"))
  assert.ok(sql.includes('SELECT 1 $fn$'))
  // Unticked items never reach the model: public needs a wording.
  assert.ok(sql.includes("CHECK (NOT is_public OR char_length(btrim(coalesce(public_text, ''))) > 0)"))
})

await check('facts: first sentence for the angle check; advice:general is a plain fact the context gives', () => {
  assert.equal(r.firstSentence('Start with where your buyers are. Then pick creators.'), 'Start with where your buyers are.')
  assert.equal(r.firstSentence('No full stop on the first line\nSecond line.'), 'No full stop on the first line')
  assert.equal(r.firstSentence('Rates went up 10.5% this year! More below.'), 'Rates went up 10.5% this year!')
  assert.equal(r.firstSentence('   '), '')
  assert.equal(r.ADVICE_FACT_ID, 'advice:general')
  assert.ok(r.checkPostText(r.ADVICE_FACT_TEXT, 'linkedin_company').problems.every((x) => !x.startsWith('banned')), 'advice fact text has no banned words')
  const server = readFileSync(path.join(REPO_ROOT, 'src/lib/posts/server.ts'), 'utf8')
  assert.ok(server.includes('fact(ADVICE_FACT_ID') && server.includes('week_drafts: weekDrafts'))
})

await check('names lookup: contact names from first / last name; every column loadKnownNames() reads exists in the SQL', () => {
  assert.equal(r.contactFullName('Sarah', 'Khan'), 'Sarah Khan')
  assert.equal(r.contactFullName(' Sarah ', null), 'Sarah')
  assert.equal(r.contactFullName(null, 'Khan'), 'Khan')
  assert.equal(r.contactFullName('', '  '), null)
  // A post naming a brand contact is caught under the joined name.
  const known = [{ name: r.contactFullName('Sarah', 'Khan'), kind: 'brand contact', ref: 'c1' }]
  assert.equal(r.unapprovedNames('We spoke with Sarah Khan this week.', known, []).length, 1)

  // Columns per table from every SQL file: CREATE TABLE bodies and ADD COLUMN,
  // minus DROP COLUMN (outreach_brand_contacts.name was dropped: 42703 in prod).
  const sqlDir = path.join(REPO_ROOT, 'supabase')
  const sql = readdirSync(sqlDir).filter((f) => f.endsWith('.sql')).map((f) => readFileSync(path.join(sqlDir, f), 'utf8')).join('\n')
  const cols = (table) => {
    const have = new Set()
    for (const m of sql.matchAll(new RegExp(`CREATE TABLE (?:IF NOT EXISTS )?(?:public\\.)?${table}\\s*\\(([\\s\\S]*?)\\n\\);`, 'gi'))) {
      for (const line of m[1].split('\n')) {
        const c = line.trim().match(/^"?([a-z_][a-z0-9_]*)"?\s+[a-z]/i)
        if (c && !/^(constraint|primary|unique|foreign|check)$/i.test(c[1])) {have.add(c[1].toLowerCase())}
      }
    }
    for (const m of sql.matchAll(new RegExp(`ALTER TABLE (?:IF EXISTS )?(?:ONLY )?(?:public\\.)?${table}\\s+ADD COLUMN (?:IF NOT EXISTS )?"?([a-z_][a-z0-9_]*)`, 'gi'))) {have.add(m[1].toLowerCase())}
    for (const m of sql.matchAll(new RegExp(`ALTER TABLE (?:IF EXISTS )?(?:public\\.)?${table}\\s+DROP COLUMN (?:IF EXISTS )?"?([a-z_][a-z0-9_]*)`, 'gi'))) {have.delete(m[1].toLowerCase())}
    return have
  }
  const server = readFileSync(path.join(REPO_ROOT, 'src/lib/posts/server.ts'), 'utf8')
  const fn = server.slice(server.indexOf('export async function loadKnownNames'), server.indexOf('export interface NameApprovalRow'))
  const reads = [...fn.matchAll(/allRows<[^>]*>\(supabase, '([a-z_]+)', '([^']+)'\)/g)]
  assert.equal(reads.length, 6, 'six tables read for names')
  for (const [, table, list] of reads) {
    const have = cols(table)
    assert.ok(have.size > 0, `no columns found for ${table}`)
    for (const c of [...list.split(',').map((x) => x.trim()), 'created_at']) {assert.ok(have.has(c), `${table}.${c} does not exist in supabase/*.sql`)}
  }
  assert.ok(!cols('outreach_brand_contacts').has('name'), 'the dropped column is seen as dropped')
})

console.log(`\n${passCount} passed, ${failCount} failed`)
process.exit(failCount ? 1 : 0)
