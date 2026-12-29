// Agent 1 pure checks: npm run posting:check (no network, no model calls).
// The writing rules themselves are tested by scripts/posting-check.mjs
// (npm run test:posting in the app); these cover the runner's side.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadPostingConfig } from '../lib/config.ts'
import { AGENTS_DIR, REPO_DIR } from '../lib/env.ts'
import { PH_SLOTS, REGULAR_SLOTS, type PostFact } from '../../src/lib/posts/rules.ts'
import {
  PRICING_SLOTS, SLOT_BRIEFS, budgetGroup, claimProblems, draftPrompt, duplicateAngleProblems, factBudgetProblems, factCheckPrompt, factsForSlot,
  buildInPublicWithoutNews, groupUses, lessonWithoutNotes, noWinsQuestion, localProblems, noLessonsQuestion, redoPrompt, refusedQuestion, repeatProblems, rewritePrompt, sameIdea, stopsRun,
  usedBlock, weeklySkip, type DraftRequest, type UsedPost,
} from './rules.ts'
import { draftSchema } from './schemas.ts'

let passed = 0
function check(name: string, fn: () => void) {
  fn()
  passed++
  console.log(`PASS  ${name}`)
}

const facts: PostFact[] = [
  { id: 'count:creators', kind: 'count', text: '412 verified creators on Infoishai', source: 'creators table' },
  { id: 'pricing:short', kind: 'pricing', text: 'Free marketplace for brands and creators. Managed campaigns have a 10% fee.', source: 'approved line' },
  { id: 'note:lessons', kind: 'note', text: 'Ask for the brief before talking about rates.', source: 'weekly notes' },
]
const req: DraftRequest = { week_of: '2027-01-04', channel: 'linkedin_personal', slot: 'lesson', track: 'regular', suggested_at: '2027-01-06T13:00:00.000Z' }
const good = [
  'I learned one thing again this week. Ask for the brief first, then talk about rates.',
  'When a brand sends the brief early, both sides know the work. The creator quotes for the real job, and the brand compares like with like.',
  'We now ask for the brief in the first reply. Deals move faster and nobody wastes a call.',
  'If you work with creators, try it on your next deal. Send the brief before the rate question.',
].join('\n\n')

check('config: drafts only, Sonnet drafts, Haiku checks, one rewrite', () => {
  const cfg = loadPostingConfig()
  assert.equal(cfg.draft_only, true)
  assert.match(cfg.models.draft.model, /sonnet/)
  assert.match(cfg.models.classify.model, /haiku/)
  assert.equal(cfg.max_rewrites, 1)
  assert.ok(cfg.max_drafts_per_run <= 6)
})

check('every slot has a brief, and the docs the run reads exist', () => {
  for (const s of [...REGULAR_SLOTS, ...PH_SLOTS]) {assert.ok(SLOT_BRIEFS[s]?.length > 20, s)}
  for (const f of ['docs/posting-voice.md', 'docs/playbook.md', 'docs/agent-admin-map.md']) {assert.ok(readFileSync(join(REPO_DIR, f), 'utf8').length > 100, f)}
  assert.ok(readFileSync(join(AGENTS_DIR, 'posting', 'prompt.md'), 'utf8').includes('fact_refs'))
})

check('Product Hunt briefs never ask for upvotes', () => {
  for (const s of PH_SLOTS) {assert.ok(!/upvote/i.test(SLOT_BRIEFS[s].replace(/never ask for upvotes/i, '')), s)}
})

check('local checks: a clean post passes; banned words, dashes, pricing and unknown facts fail', () => {
  assert.deepEqual(localProblems(good, 'linkedin_personal', 'regular', ['note:lessons'], facts), [])
  assert.ok(localProblems(good, 'linkedin_personal', 'regular', [], facts).some((p) => p.includes('cite at least one')))
  assert.ok(localProblems(good, 'linkedin_personal', 'regular', ['note:made_up'], facts).some((p) => p.includes('note:made_up')))
  assert.ok(localProblems(`${good}\n\nIt really works.`, 'linkedin_personal', 'regular', ['note:lessons'], facts).length > 0)
  assert.ok(localProblems(good.replace('first, then', 'first \u2014 then'), 'linkedin_personal', 'regular', ['note:lessons'], facts).length > 0)
  assert.ok(localProblems(`${good}\n\nInfoishai has no platform fees.`, 'linkedin_personal', 'regular', ['note:lessons'], facts).length > 0)
  assert.ok(localProblems('Too short.', 'linkedin_personal', 'regular', ['note:lessons'], facts).length > 0)
})

check('prompts carry the facts with ids, the names list and the voice', () => {
  const p = draftPrompt(req, facts, { launch_date: null, approved_names: [] })
  assert.ok(p.includes('[count:creators]') && p.includes('[note:lessons]'))
  assert.ok(p.includes('approved to name): none'))
  assert.ok(p.includes('first person'))
  assert.ok(p.includes('18:00 PKT'))
  const c = draftPrompt({ ...req, channel: 'linkedin_company', slot: 'tip' }, facts, { launch_date: '2027-02-01', approved_names: ['Acme'] })
  assert.ok(c.includes('"we"') && c.includes('Acme') && c.includes('2027-02-01'))
  const r = redoPrompt(req, 'old text', 'shorter please', facts)
  assert.ok(r.includes('<note>\nshorter please\n</note>') && r.includes('never adds facts'))
  const w = rewritePrompt('TASK', 'bad', ['banned word: just'])
  assert.ok(w.startsWith('TASK') && w.includes('- banned word: just') && w.includes('<last_draft>\nbad'))
  assert.ok(factCheckPrompt('post', facts).includes('<post>\npost\n</post>'))
})

check('fact check findings become problems; refused slots become one question each', () => {
  assert.deepEqual(claimProblems([]), [])
  assert.match(claimProblems([{ claim: '3x more replies', why: 'no fact' }])[0], /unsupported claim: "3x more replies"/)
  const q = refusedQuestion(req, ['a', 'b'])
  assert.equal(q.dedupe_key, 'post_refused:2027-01-04:linkedin_personal:lesson')
  assert.ok(q.note.includes('- a') && q.note.includes('nothing was saved'))
})

check('weekly skip: off, queue full (6 pending), nothing to draft', () => {
  const slot = { slot: 'lesson' as const, channel: 'linkedin_personal' as const, track: 'regular' as const, date: '2027-01-06', suggested_at: req.suggested_at }
  assert.equal(weeklySkip({ enabled: false, room: 3, slots: [slot] }), 'posting_off')
  assert.equal(weeklySkip({ enabled: true, room: 0, slots: [] }), 'queue_full')
  assert.equal(weeklySkip({ enabled: true, room: 2, slots: [] }), 'nothing_to_draft')
  assert.equal(weeklySkip({ enabled: true, room: 2, slots: [slot] }), null)
  assert.ok(stopsRun('queue_full') && stopsRun('posting_off') && !stopsRun('already_drafted') && !stopsRun(undefined))
})

// ── Fact budget ─────────────────────────────────────────────────────────────

const weekFacts: PostFact[] = [
  { id: 'count:creators', kind: 'count', text: '412 creators have a public profile', source: 'database' },
  { id: 'count:creators_new_7d', kind: 'count', text: '9 creators joined in the last 7 days', source: 'database' },
  { id: 'product:platforms', kind: 'product', text: 'Infoishai covers YouTube, LinkedIn, X, TikTok, Instagram.', source: 'constants' },
  { id: 'product:countries', kind: 'product', text: 'Infoishai covers creators in 9 countries.', source: 'constants' },
  { id: 'pricing:short', kind: 'pricing', text: 'Free marketplace for brands and creators. Managed campaigns have a 10% fee.', source: 'approved line' },
  { id: 'pricing:full', kind: 'pricing', text: 'The Infoishai marketplace is free ...', source: 'approved line' },
  { id: 'advice:general', kind: 'advice', text: 'General advice, no claims.', source: 'no claims' },
  { id: 'note:lessons', kind: 'note', text: 'Ask for the brief before rates.', source: 'weekly notes' },
  { id: 'note:wins', kind: 'note', text: 'First managed deal signed.', source: 'weekly notes' },
  { id: 'launch:date', kind: 'launch', text: 'Launch on 2027-02-01.', source: 'settings' },
  { id: 'name:Acme', kind: 'approved_name', text: 'Acme is approved to name.', source: 'approved to name' },
]
const ids = (fs: readonly PostFact[]) => fs.map((f) => f.id)
const post = (slot: UsedPost['slot'], refs: string[], first = 'Something else entirely here.', angle: string | null = null, channel: UsedPost['channel'] = 'linkedin_personal'): UsedPost =>
  ({ channel, slot, fact_refs: refs, angle, first_sentence: first })
const regularPlan = ['build_in_public', 'lesson', 'how_to', 'tip_2', 'tip'] as const

check('fact budget: groups, exempt facts, a post citing both pricing lines counts once', () => {
  assert.equal(budgetGroup('pricing:short'), 'pricing')
  assert.equal(budgetGroup('pricing:full'), 'pricing')
  assert.equal(budgetGroup('product:platforms'), 'product:platforms')
  for (const e of ['advice:general', 'launch:date', 'name:Acme']) {assert.equal(budgetGroup(e), null, e)}
  const u = groupUses([post('build_in_public', ['pricing:short', 'pricing:full', 'count:creators', 'advice:general'])])
  assert.equal(u.get('pricing'), 1)
  assert.equal(u.get('count:creators'), 1)
  assert.equal(u.has('advice:general'), false)
})

check('fact budget: platforms, countries and the creator count in one post a week, across both channels', () => {
  const first = factsForSlot('build_in_public', weekFacts, [], regularPlan)
  for (const f of ['product:platforms', 'product:countries', 'count:creators']) {assert.ok(ids(first).includes(f), f)}
  const used = [post('build_in_public', ['product:platforms', 'product:countries', 'count:creators'])]
  for (const slot of ['how_to', 'tip_2', 'tip', 'product_update'] as const) {
    const later = ids(factsForSlot(slot, weekFacts, used, regularPlan))
    for (const f of ['product:platforms', 'product:countries', 'count:creators']) {assert.ok(!later.includes(f), `${slot} still offered ${f}`)}
  }
  // Used on the company page = gone for Faizan's posts too.
  const company = [post('tip_2', ['count:creators'], 'x', null, 'linkedin_company')]
  assert.ok(!ids(factsForSlot('how_to', weekFacts, company, regularPlan)).includes('count:creators'))
})

check('fact budget: pricing only on marketplace / managed slots, two posts a week at most', () => {
  for (const slot of ['lesson', 'how_to', 'opinion', 'tip', 'tip_2'] as const) {
    assert.ok(!PRICING_SLOTS.has(slot))
    assert.ok(!ids(factsForSlot(slot, weekFacts, [], regularPlan)).some((f) => f.startsWith('pricing:')), slot)
  }
  for (const slot of ['product_update', 'build_in_public', 'ph_launching', 'ph_launch_day_company'] as const) {
    assert.ok(ids(factsForSlot(slot, weekFacts, [], regularPlan)).includes('pricing:short'), slot)
  }
  const one = [post('build_in_public', ['pricing:short'])]
  assert.ok(ids(factsForSlot('product_update', weekFacts, one, regularPlan)).includes('pricing:full'), 'second post still allowed')
  const two = [...one, post('product_update', ['pricing:full'], 'y', null, 'linkedin_company')]
  assert.ok(!ids(factsForSlot('ph_launching', weekFacts, two, regularPlan)).some((f) => f.startsWith('pricing:')), 'third post refused')
})

check('fact budget: any fact used once is not offered again; exempt facts always are', () => {
  const used = [post('build_in_public', ['note:wins', 'count:creators_new_7d', 'advice:general', 'launch:date', 'name:Acme'])]
  const later = ids(factsForSlot('ph_launching', weekFacts, used, regularPlan))
  assert.ok(!later.includes('note:wins') && !later.includes('count:creators_new_7d'))
  for (const f of ['advice:general', 'launch:date', 'name:Acme']) {assert.ok(later.includes(f), f)}
})

check('fact budget: reserved notes and a single shipped feature stay with their slot', () => {
  const withShip: PostFact[] = [...weekFacts, { id: 'shipped:1', kind: 'shipped', text: 'Contracts appear on their own.', source: 'shipped' }]
  assert.ok(ids(factsForSlot('lesson', withShip, [], regularPlan)).includes('note:lessons'))
  for (const slot of ['build_in_public', 'how_to', 'tip'] as const) {assert.ok(!ids(factsForSlot(slot, withShip, [], regularPlan)).includes('note:lessons'), slot)}
  const plan = ['build_in_public', 'lesson', 'how_to', 'product_update', 'tip'] as const
  assert.ok(!ids(factsForSlot('build_in_public', withShip, [], plan)).includes('shipped:1'), 'kept for the product update')
  assert.ok(ids(factsForSlot('product_update', withShip, [], plan)).includes('shipped:1'))
  const two: PostFact[] = [...withShip, { id: 'shipped:2', kind: 'shipped', text: 'A second feature.', source: 'shipped' }]
  assert.ok(ids(factsForSlot('build_in_public', two, [], plan)).includes('shipped:1'), 'two shipped = both open')
})

check('fact budget problems: refs outside the offer are refused; the lesson must cite note:lessons', () => {
  const offered = factsForSlot('tip', weekFacts, [post('build_in_public', ['count:creators'])], regularPlan)
  assert.deepEqual(factBudgetProblems('tip', ['advice:general'], offered), [])
  const p = factBudgetProblems('tip', ['count:creators', 'pricing:short'], offered)
  assert.equal(p.length, 1)
  assert.ok(p[0].includes('count:creators') && p[0].includes('pricing:short'))
  const lessonOffer = factsForSlot('lesson', weekFacts, [], regularPlan)
  assert.ok(factBudgetProblems('lesson', ['advice:general'], lessonOffer).some((x) => x.includes('note:lessons')))
  assert.deepEqual(factBudgetProblems('lesson', ['note:lessons'], lessonOffer), [])
  // The runner's localProblems checks against the offered facts: an id not offered fails there too.
  assert.ok(localProblems(good, 'linkedin_personal', 'regular', ['count:creators'], offered).some((x) => x.includes('count:creators')))
})

check('lessons: no note = slot skipped with one question; with a note the lesson brief points at it', () => {
  assert.equal(lessonWithoutNotes('lesson', weekFacts), false)
  assert.equal(lessonWithoutNotes('lesson', weekFacts.filter((f) => f.id !== 'note:lessons')), true)
  assert.equal(lessonWithoutNotes('how_to', []), false)
  const q = noLessonsQuestion(req)
  assert.equal(q.subject, "No lessons in this week's notes")
  assert.equal(q.dedupe_key, 'post_no_lessons:2027-01-04:linkedin_personal')
  assert.ok(SLOT_BRIEFS.lesson.includes('note:lessons') && SLOT_BRIEFS.lesson.includes('name:*'))
})

check('prompts: used_this_week lists earlier posts and withheld facts; the schema picks before it writes', () => {
  const used = [post('tip_2', ['advice:general'], 'Start with where your buyers are.', 'Pick creators by where buyers spend time', 'linkedin_company')]
  const offered = factsForSlot('tip', weekFacts, used, regularPlan)
  const block = usedBlock(used, weekFacts, offered)
  assert.ok(block.includes('Start with where your buyers are.') && block.includes('Pick creators by where buyers'))
  assert.ok(block.includes('pricing:short') && block.includes('note:lessons'), 'withheld facts named')
  const p = draftPrompt({ ...req, channel: 'linkedin_company', slot: 'tip' }, offered, { launch_date: null, approved_names: [], used: block })
  assert.ok(p.includes('<used_this_week>') && !p.includes('[pricing:short]') && p.includes('[advice:general]'))
  assert.deepEqual(Object.keys(draftSchema.shape), ['angle', 'opening_idea', 'fact_refs', 'text', 'notes'])
  assert.ok(factCheckPrompt('x', offered, used).includes('<earlier_posts>'))
})

check('build in public: no Wins and no shipped feature = slot skipped with one question', () => {
  const bare = weekFacts.filter((f) => f.id !== 'note:wins')
  assert.equal(buildInPublicWithoutNews('build_in_public', bare), true)
  assert.equal(buildInPublicWithoutNews('build_in_public', weekFacts), false, 'wins in the notes')
  assert.equal(buildInPublicWithoutNews('build_in_public', [...bare, { id: 'shipped:1', kind: 'shipped', text: 'x', source: 'shipped' }]), false, 'a shipped feature')
  assert.equal(buildInPublicWithoutNews('how_to', bare), false)
  const q = noWinsQuestion({ ...req, slot: 'build_in_public' })
  assert.equal(q.subject, "No wins or shipped features in this week's notes")
  assert.equal(q.dedupe_key, 'post_no_wins:2027-01-04:linkedin_personal')
})

// ── Same angle, same opening ────────────────────────────────────────────────

check('same idea: the tip / tip_2 repeat and paraphrases match; different openings do not', () => {
  assert.ok(sameIdea('Start with where your buyers are.', 'Start where your buyers spend their time.'))
  assert.ok(sameIdea('Start with where your buyers are.', 'We always start with where the buyers are.'))
  assert.ok(sameIdea('Send the brief before you ask about rates.', 'Ask for rates only after you send the brief.'))
  assert.ok(!sameIdea('Start with where your buyers are.', 'Send the brief before you ask about rates.'))
  assert.ok(!sameIdea('I spent this week on contracts.', 'Creators on Infoishai now see every brand in one table.'))
  // Shared words like Infoishai, creators, brands are not an idea.
  assert.ok(!sameIdea('Infoishai brands and creators.', 'Creators and brands on Infoishai.'))
  assert.ok(!sameIdea('', 'Anything.'))
})

check('duplicate angle: a later post repeating an earlier opening or angle gets a redraft problem', () => {
  const earlier = [post('tip_2', ['advice:general'], 'Start with where your buyers are.', 'Find creators where your buyers already are', 'linkedin_company')]
  const repeat = 'Start where your buyers spend their time. Then pick creators there.'
  const p = duplicateAngleProblems(repeat, 'Go where the buyers are', earlier)
  assert.equal(p.length, 1)
  assert.ok(p[0].includes('Creator or brand tip (no product update this week)') && p[0].includes('Pick another angle'))
  // Same angle, different first sentence: still caught by the angle.
  assert.equal(duplicateAngleProblems('Most brands skip one step. Here it is.', 'Find creators where your buyers already are', earlier).length, 1)
  assert.deepEqual(duplicateAngleProblems('Send the brief before you talk about rates. It saves a call.', 'Brief first, rates second', earlier), [])
  assert.deepEqual(duplicateAngleProblems(repeat, 'x', []), [])
  assert.match(repeatProblems([{ slot: 'tip_2', why: 'both say go where buyers are' }])[0], /earlier tip_2 post/)
})

console.log(`\n${passed} passed`)
