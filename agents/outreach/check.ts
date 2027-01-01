// Agent 5 pure checks: npm run outreach:check (no network, no model, no email).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { bannedWords, dropDomainBrandMatch, isBlockedCreator, routeAsBrand } from './rules.ts'
import { errorCause, isTransientCause, nextFailure, STUCK_AFTER_RUNS } from './rules.ts'
import { applyFeeOnTop, checkDraft, dbPayload, feeOnTopLine, feeOnTopNote, feeOnTopRates, finishDraft, grossUpNetRate, mergeExtracted, type CheckOptions } from './rules.ts'
import { NEEDS_YOU_FLAGS, NO_VETTING, type Extracted } from './schemas.ts'
import { AGENT5_SCHEMAS, schemaProblems, schemaSize } from './schema-size.ts'

let passed = 0
function check(name: string, fn: () => void) {
  fn()
  passed++
  console.log(`PASS  ${name}`)
}

const ex = (o: Partial<Extracted>): Extracted => ({
  rates: [], other_rates: [], availability: null, next_available_date: null, min_lead_days: null, payment_methods: [], upfront_pct: null,
  fee_on_top: false, audience_countries: [], audience_languages: [], past_collabs: [], conditions: null, accounts_offered: [],
  persona_name: false, persona_reason: null, unread_links: [],
  manager: { is_manager: false, name: null, company: null, type: null, countries: [], platforms: [], other_creators: null, terms: null },
  vetting: { shown: false, source: null, period: null, ads_share_pct: null, top_countries: [], date_shown: null, attachment_names: [] },
  ...o,
})
const rate = (price: number, label = 'YouTube integration', currency: 'USD' | 'EUR' = 'USD') =>
  ({ format: 'yt_integration' as const, label, price, currency, usage_rights: null, usage_note: null })

check('vetting: analytics shown become a vetting check on the Database update; the same check on file or a missing number, none', () => {
  const shown = { shown: true, source: 'studio_screenshot' as const, period: '28d' as const, ads_share_pct: 12, top_countries: [{ country: 'United States', pct: 40 }, { country: 'India', pct: 30 }, { country: 'Germany', pct: 10 }], date_shown: '2026-12-01', attachment_names: ['studio.png'] }
  const empty = { entry: null, rates: [] }
  const p = dbPayload(ex({ vetting: shown }), empty, false, '2026-12-10', '2026-12-09')
  assert.ok(p?.vetting, 'a vetting check is proposed on its own')
  assert.equal(p.vetting.checked_at, '2026-12-01')
  assert.equal(p.vetting.target_country_share_pct, 50) // US 40 + DE 10, India left out
  assert.deepEqual(p.vetting.top_countries, [{ country: 'US', pct: 40 }, { country: 'IN', pct: 30 }, { country: 'DE', pct: 10 }])
  assert.equal(p.vetting.presenter_real, null, 'the reviewer judges the presenter')
  assert.equal(dbPayload(ex({ vetting: shown }), { ...empty, vetting: [{ checked_at: '2026-12-01', period: '28d', ads_share_pct: '12.00' }] }, false, '2026-12-10'), null)
  assert.equal(dbPayload(ex({ vetting: { ...shown, ads_share_pct: null } }), empty, false, '2026-12-10'), null)
  assert.equal(dbPayload(ex({ vetting: { ...shown, period: null } }), empty, false, '2026-12-10'), null)
  // No date on the screenshot: the day the email came in.
  assert.equal(dbPayload(ex({ vetting: { ...shown, date_shown: null } }), empty, false, '2026-12-10', '2026-12-09')?.vetting?.checked_at, '2026-12-09')
  // The latest analytics shown in a run wins.
  assert.equal(mergeExtracted([ex({ vetting: shown }), ex({}), ex({ vetting: { ...shown, ads_share_pct: 3 } })])?.vetting.ads_share_pct, 3)
})

check('fee on top: creator rate = net / 0.9, rounded up to the next 5', () => {
  assert.equal(grossUpNetRate(4000), 4445) // 4444.44
  assert.equal(grossUpNetRate(4500), 5000) // exact, no extra 5
  assert.equal(grossUpNetRate(900), 1000)
  assert.equal(grossUpNetRate(1000), 1115) // 1111.11
  assert.equal(grossUpNetRate(100), 115) // 111.11
  assert.equal(grossUpNetRate(99.5), 115) // 110.56
  for (const net of [1, 7, 333, 1234.56, 5076, 9999]) {
    const r = grossUpNetRate(net)
    assert.equal(r % 5, 0, `multiple of 5 for ${net}`)
    assert.ok(r * 0.9 >= net - 1e-9, `creator keeps at least the net rate for ${net}`)
    assert.ok((r - 5) * 0.9 < net, `the smallest such rate for ${net}`)
  }
})

check('fee on top: no separate fee; the brand 10% (min $100) goes on the creator rate', () => {
  const [r] = feeOnTopRates(ex({ fee_on_top: true, rates: [rate(4000)] }))
  assert.deepEqual(r, { label: 'YouTube integration', currency: 'USD', net: 4000, rate: 4445, receive: 4000.5, brand_fee: 444.5, brand_pays: 4889.5 })
  const [small] = feeOnTopRates(ex({ fee_on_top: true, rates: [rate(450)] }))
  assert.equal(small.rate, 500)
  assert.equal(small.brand_fee, 100)
  assert.equal(small.brand_pays, 600)
  assert.deepEqual(feeOnTopRates(ex({ rates: [rate(4000)] })), [], 'only when they asked')
})

check('fee on top: the Database update stores the creator rate, with the net rate in the note', () => {
  const out = applyFeeOnTop(ex({ fee_on_top: true, rates: [rate(4000)] }))
  assert.equal(out.rates[0].price, 4445)
  assert.match(out.rates[0].usage_note ?? '', /Net \$4,000 asked with our 10% on top/)
  assert.equal(applyFeeOnTop(ex({ rates: [rate(4000)] })).rates[0].price, 4000)
  assert.equal(mergeExtracted([ex({}), ex({ fee_on_top: true })])?.fee_on_top, true, 'any message asking for it counts')
})

check('fee on top: the draft gets one runner line with the rate, in place of the fee line; the note shows the sum', () => {
  const rs = feeOnTopRates(ex({ fee_on_top: true, rates: [rate(4000), rate(900, 'Instagram Reel', 'EUR')] }))
  const line = feeOnTopLine(rs) as string
  assert.equal(line, 'As you asked, our 10% goes on top of your rate instead of coming out of it. Your creator rate becomes $4,445 for YouTube integration (you receive $4,000.50); EUR 1,000 for Instagram Reel (you receive EUR 900).')
  assert.ok(!/[—–]/.test(line) && !/\b(can|just|that|may)\b/i.test(line), 'writing rules')
  const draft = finishDraft('Thanks for the rates.\n\nBest,', 'Faizan', 'Infoishai Ltd', line)
  assert.equal(draft.split(line).length, 2)
  assert.ok(!draft.includes('comes out of your rate'), 'no marketplace fee line as well')
  const redone = finishDraft(`Thanks again.\n\n${line}\n\nBest,`, 'Faizan', 'Infoishai Ltd', line)
  assert.equal(redone.split(line).length, 2, 'a redraft never repeats the line')
  const opts: CheckOptions = { banned: [], feeSaid: false, creator: true, openBrief: false, askedPayment: false, askedBudget: false, playbook: '' }
  assert.ok(!checkDraft(`Thanks.\n\n${line}`, opts).some((p) => p.includes('fee')), 'the runner line never fails the fee check')
  assert.ok(checkDraft('Thanks. Our 10% goes on top.', opts).some((p) => p.includes('fee')), 'the model still writes no fee text')
  const note = feeOnTopNote(rs)
  assert.ok(note.includes('net $4,000 / 0.9 = creator rate $4,445; brand pays $4,445 + $444.50 = $4,889.50'))
  assert.equal(feeOnTopNote([]), '')
})

check('needs you: exclusivity and quoted payment terms never skip the draft', () => {
  assert.deepEqual([...NEEDS_YOU_FLAGS], ['legal_terms', 'payment_details', 'suspicious'])
})

check('brand path: CRM lead type, then sender role; agencies and managers never', () => {
  const dom = { lead_type: 'brand' as const, via: 'domain aipromo.io', contact_id: null, thread: false }
  const r = (match: typeof dom | null | { lead_type: 'creator' | 'brand' | 'partner'; via: string; contact_id: string | null; thread: boolean }, sender_kind: string, extra: Partial<{ category: string; manages_other_creators: boolean }> = {}) =>
    ({ match, sender_kind, category: extra.category ?? 'question', manages_other_creators: extra.manages_other_creators ?? false })
  // A creator lead (C-2272, C-2280 through the thread) is never a brand.
  assert.equal(routeAsBrand(r({ lead_type: 'creator', via: 'thread (in-reply-to) x@y.com', contact_id: null, thread: true }, 'brand')), false)
  assert.equal(routeAsBrand(r({ lead_type: 'creator', via: 'email a@b.com', contact_id: null, thread: false }, 'agency_or_manager')), false)
  // A brand contact or a thread with a brand stays a brand reply.
  assert.equal(routeAsBrand(r({ lead_type: 'brand', via: 'email cmo@acme.com', contact_id: 'ct1', thread: false }, 'agency_or_manager')), true)
  assert.equal(routeAsBrand(r({ lead_type: 'brand', via: 'thread (subject) cmo@acme.com', contact_id: null, thread: true }, 'agency_or_manager')), true)
  // A domain-only brand match from an agency (AI Promo, TalenTube) is dropped.
  assert.equal(dropDomainBrandMatch(r(dom, 'agency_or_manager')), true)
  assert.equal(routeAsBrand(r(dom, 'agency_or_manager')), false)
  assert.equal(dropDomainBrandMatch(r(dom, 'creator')), true)
  assert.equal(dropDomainBrandMatch(r(dom, 'unknown', { category: 'partner_manager' })), true)
  assert.equal(dropDomainBrandMatch(r(dom, 'brand', { manages_other_creators: true })), true)
  assert.equal(dropDomainBrandMatch(r(dom, 'brand')), false)
  assert.equal(routeAsBrand(r(dom, 'brand')), true)
  assert.equal(routeAsBrand(r(dom, 'unknown')), true, 'a domain match with no role stays a brand (never miss a brand)')
  // Unmatched senders: only a brand role takes the brand path.
  assert.equal(routeAsBrand(r(null, 'brand')), true)
  assert.equal(routeAsBrand(r(null, 'agency_or_manager')), false)
  assert.equal(routeAsBrand(r(null, 'brand', { category: 'partner_manager' })), false)
  assert.equal(routeAsBrand(r(null, 'unknown')), false)
})

check('a creator blocked from campaigns gets no draft, Database update or partner link', () => {
  assert.equal(isBlockedCreator({ block: { blocked: true } }), true, 'members and agents get { blocked: true }')
  assert.equal(isBlockedCreator({ block: { blocked: true, reason: 'paid_engagement' } }), true)
  assert.equal(isBlockedCreator({ status: 'replied' }), false)
  assert.equal(isBlockedCreator({ block: null }), false)
  assert.equal(isBlockedCreator(null), false)
})

check('writing: replies refuse only the hype words; everyday words pass; no crypto payment method', () => {
  const playbook = readFileSync(new URL('../../docs/playbook.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  const words = bannedWords(playbook)
  assert.ok(words.includes('exciting') && words.includes('game-changer') && words.includes('unlock'))
  for (const w of ['can', 'may', 'just', 'that', 'very', 'really', 'could', 'maybe']) {assert.ok(!words.includes(w), w)}
  const opts: CheckOptions = { banned: words, feeSaid: true, creator: false, openBrief: false, askedPayment: false, askedBudget: false, playbook }
  assert.deepEqual(checkDraft('Thanks. That works, and I can send the details. Just reply when ready.\n\nBest,', opts), [])
  assert.ok(checkDraft('This is an exciting fit.\n\nBest,', opts).some((p) => p.startsWith('banned words')))
  assert.deepEqual(bannedWords('- Banned words: a, b.'), ['a', 'b'], 'older playbook: the Banned words line')
})

check('structured-output schemas stay under the grammar size limits', () => {
  for (const [name, schema] of Object.entries(AGENT5_SCHEMAS)) {
    assert.deepEqual(schemaProblems(name, schemaSize(schema)), [], `${name} grew: split it or run npm run outreach:schema-check`)
  }
  // The 28 Dec 2026 shape (vetting inside extract) must fail the limits.
  const joined = schemaSize(AGENT5_SCHEMAS.extractSchema)
  const vet = schemaSize(AGENT5_SCHEMAS.vettingSchema)
  assert.ok(schemaProblems('joined', { chars: joined.chars + vet.chars, nullable: joined.nullable + vet.nullable, anyOf: joined.anyOf + vet.anyOf, enums: joined.enums + vet.enums }).length > 0)
  assert.equal(NO_VETTING.shown, false)
})

check('errors: grouped by cause; the same lasting error 3 runs in a row = stuck', () => {
  assert.equal(errorCause('400 {"type":"error","error":{"type":"invalid_request_error","message":"The compiled grammar is too large, which would cause performance issues. Simplify your tool schemas"}}'), 'grammar too large')
  assert.equal(errorCause('fetch failed'), 'network')
  const credit = errorCause('400 Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.')
  assert.equal(credit, 'API credit used up')
  assert.ok(isTransientCause(credit), 'an empty account never makes a message stuck')
  assert.ok(isTransientCause(errorCause('401 {"type":"error","error":{"type":"authentication_error"}}')))
  assert.equal(errorCause('529 {"type":"error","error":{"type":"overloaded_error"}}'), 'API unavailable')
  assert.equal(errorCause('429 rate_limit_error'), 'rate limited')
  assert.equal(errorCause('Request timed out.'), 'timeout')
  assert.match(errorCause('400 invalid lead id\n  at x'), /^other: 400 invalid lead id at x/)
  assert.ok(isTransientCause('network') && !isTransientCause('grammar too large'))
  const now = '2027-01-01T00:00:00Z'
  let f = nextFailure(undefined, 'grammar too large', now)
  assert.equal(f.stuck, false)
  f = nextFailure(f.failure, 'network', now)
  assert.equal(f.failure.runs, 1, 'a network error does not count')
  f = nextFailure(f.failure, 'grammar too large', now)
  assert.equal(f.stuck, false)
  f = nextFailure(f.failure, 'grammar too large', now)
  assert.equal(f.failure.runs, STUCK_AFTER_RUNS)
  assert.equal(f.stuck, true)
  assert.equal(nextFailure({ cause: 'grammar too large', runs: 2, first_at: now }, 'other: x', now).failure.runs, 1, 'a new cause starts again')
  assert.equal(nextFailure(undefined, 'network', now).stuck, false)
})

console.log(`\n${passed} passed`)
