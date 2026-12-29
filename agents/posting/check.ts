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
  SLOT_BRIEFS, claimProblems, draftPrompt, factCheckPrompt, localProblems, redoPrompt, refusedQuestion, rewritePrompt, stopsRun, weeklySkip,
  type DraftRequest,
} from './rules.ts'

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

console.log(`\n${passed} passed`)
