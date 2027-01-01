// Agent 7 pure checks: npm run briefing:check (no network, no email).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { checkRecipient, cleanSubject, createOwnerMailer, RESEND_API_URL, resendBody, SEND_TIMEOUT_MS } from '../lib/mailer.ts'
import { loadBriefingConfig } from '../lib/config.ts'
import { anthropicProblem, anthropicProblemNote } from '../../src/lib/agent-errors.ts'
import { causeList, deletedBacklogLine, discoveryLine, displayCompany, groupAlerts, noDashes, refreshEta, renderAlert, renderAlertDigest, renderBriefing, seoLine, topBrandsLine } from './render.ts'
import { decideBriefing, fallbackSubject, slotFromClock } from './slot.ts'
import type { BriefingAlert, BriefingFacts } from './types.ts'

let passed = 0
function check(name: string, fn: () => void) {
  fn()
  passed++
  console.log(`PASS  ${name}`)
}

const own = ['getinfoishai.com', 'infoishai.com', 'buildxagents.com']

check('recipient lock: exactly one valid personal address', () => {
  assert.deepEqual(checkRecipient(' Me@Example.com ', own), { ok: true, address: 'me@example.com' })
  for (const bad of [undefined, '', 'a@b.com,c@d.com', 'a@b.com; c@d.com', 'Faizan <a@b.com>', 'a b@c.com', 'not-an-email', 'a@b', '"a"@b.com']) {
    assert.equal(checkRecipient(bad, own).ok, false, String(bad))
  }
})

check('recipient lock: never one of our own mailboxes or domains', () => {
  assert.equal(checkRecipient('faizan@getinfoishai.com', own).ok, false)
  assert.equal(checkRecipient('alerts@getinfoishai.com', own).ok, false)
  assert.equal(checkRecipient('x@other.com', own, ['x@other.com']).ok, false)
})

check('subjects are one header-safe line', () => {
  assert.equal(cleanSubject('[Infoishai] Brand replied: Acme\r\nBcc: evil@x.com'), '[Infoishai] Brand replied: Acme Bcc: evil@x.com')
  assert.ok(!/[\r\n]/.test(cleanSubject('a\nb\rc')))
})

// Resend sends: one request shape, fake fetch only (no network).
type Captured = { url: string; init: RequestInit }
function fakeFetch(status: number, body: unknown, seen: Captured[]): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    seen.push({ url: String(url), init: init ?? {} })
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
  }) as typeof fetch
}
const asyncChecks: [string, () => Promise<void>][] = []
const checkAsync = (name: string, fn: () => Promise<void>) => { asyncChecks.push([name, fn]) }

checkAsync('Resend: one POST over HTTPS, only from/to/subject/text, to = BRIEFING_RECIPIENT alone', async () => {
  const seen: Captured[] = []
  const m = createOwnerMailer({ from: 'alerts@getinfoishai.com', apiKey: 're_test', recipient: 'me@example.com', fetchImpl: fakeFetch(200, { id: 'msg_1' }, seen) })
  assert.deepEqual(await m.sendToOwner('Hi\r\nBcc: evil@x.com', 'body'), { messageId: 'msg_1' })
  assert.equal(seen.length, 1)
  assert.equal(seen[0].url, RESEND_API_URL)
  assert.ok(RESEND_API_URL.startsWith('https://'))
  assert.equal(seen[0].init.method, 'POST')
  assert.equal((seen[0].init.headers as Record<string, string>).Authorization, 'Bearer re_test')
  const body = JSON.parse(String(seen[0].init.body))
  assert.deepEqual(Object.keys(body).sort(), ['from', 'subject', 'text', 'to'])
  assert.deepEqual(body.to, ['me@example.com'])
  assert.equal(body.from, 'Infoishai agents <alerts@getinfoishai.com>')
  assert.equal(body.subject, 'Hi Bcc: evil@x.com')
  assert.deepEqual(resendBody('a@getinfoishai.com', 'me@example.com', 's', 't').to, ['me@example.com'])
})

checkAsync('Resend: a refusal fails the run with the status and never prints the key', async () => {
  const m = createOwnerMailer({ from: 'alerts@getinfoishai.com', apiKey: 're_secret_value', recipient: 'me@example.com', fetchImpl: fakeFetch(403, { message: 'The getinfoishai.com domain is not verified.' }, []) })
  await assert.rejects(m.sendToOwner('s', 't'), (e: Error) => e.message.includes('HTTP 403') && e.message.includes('not verified') && !e.message.includes('re_secret_value'))
  const noId = createOwnerMailer({ from: 'alerts@getinfoishai.com', apiKey: 'k', recipient: 'me@example.com', fetchImpl: fakeFetch(200, {}, []) })
  await assert.rejects(noId.sendToOwner('s', 't'), /without a message id/)
})

checkAsync('Resend: a stuck send times out instead of hanging (default 15 s)', async () => {
  assert.equal(SEND_TIMEOUT_MS, 15_000)
  const hang = ((_u: unknown, init?: RequestInit) => new Promise<Response>((_, reject) => {
    init?.signal?.addEventListener('abort', () => reject(init.signal?.reason))
  })) as typeof fetch
  const m = createOwnerMailer({ from: 'alerts@getinfoishai.com', apiKey: 'k', recipient: 'me@example.com', timeoutMs: 50, fetchImpl: hang })
  const t0 = Date.now()
  await assert.rejects(m.sendToOwner('s', 't'), /timed out/)
  assert.ok(Date.now() - t0 < 2000)
})

const cfg = loadBriefingConfig()
check('config: sends only from alerts@getinfoishai.com, an own domain', () => {
  assert.equal(cfg.email.from, 'alerts@getinfoishai.com')
  assert.equal(cfg.email.send_timeout_ms, 15_000)
  assert.ok(cfg.own_domains.includes('getinfoishai.com'))
})

const facts: BriefingFacts = {
  date: '2026-12-12', day_start: '', day_end: '', generated_at: '2026-12-12T16:00:00Z',
  approvals: { pending: 3, by_type: { reply: 2, status_change: 1 }, by_priority: { urgent: 1, normal: 2 }, oldest_pending_at: '2026-12-11T10:00:00Z', open_questions: 0,
    items: [{ id: 'a1', type: 'status_change', priority: 'urgent', agent: 'outreach', lead_type: 'brand', lead_id: 'B-0012', name: 'Acme', note: 'Brand replied — wants a call', created_at: '2026-12-12T09:00:00Z' }] },
  learnings_new: 2, youtube_due: { creators: 4, brands: 0, cutoff: '', overdue_creators: 3, overdue_brands: 0 },
  deals: [
    { lead_id: 'B-0012', company: 'Acme', status: 'call_booked', owner: 'Faizan', contact: 'Jo', follow_up_date: '2026-12-14', last_activity_at: null },
    { lead_id: 'B-0025', company: 'https://www.getastra.com/autonomous-pentesting?utm_source=Youtube', status: 'replied', owner: 'Faizan', contact: null, follow_up_date: null, last_activity_at: null },
  ],
  today: { creators_added: 10, brands_added: 2, sent: 20, replies: 3, opt_outs: 1, bounces: 1, not_interested: 0, database_creators_added: 1, database_creators_with_rates: 1 },
  reply_rate_7d: { sent: 100, replies: 9, pct: 9 },
  notable: [], runs: [{ agent: 'outreach', started_at: '2026-12-12T07:00:00Z', finished_at: null, status: 'partial', error: null, read: 5, approvals_added: 3, errors: 1, mailbox_errors: ['a@b.com: auth failed'], cost_usd: 0 }],
  last_run: { outreach: '2026-12-12T07:00:00Z' }, followups_due_tomorrow: { creators: 5, brands: 1 },
  cost: { month: '2026-12', spent_usd: 0.72, budget_usd: 50, pct: 1.4, paused_non_urgent: false, runs: 4 }, briefing_emails_today: 0,
}

check('briefing: sections in the spec order, with cost, YouTube link and no dashes', () => {
  const { subject, text } = renderBriefing(facts, cfg, { headline: 'One brand wants a call.', notable: ['Acme replied — wants a call.'] }, new Date('2026-12-12T16:00:00Z'))
  const order = ['NEEDS YOU NOW', 'DEALS', "TODAY'S NUMBERS", 'NOTABLE REPLIES', 'PROBLEMS', 'TOMORROW'].map((h) => text.indexOf(`\n${h}\n`))
  assert.ok(order.every((i, n) => i > 0 && (n === 0 || i > order[n - 1])), String(order))
  assert.ok(text.includes('API cost this month: $0.72 of $50 (1.4%)'))
  assert.ok(text.includes('/admin/outreach/creators?owner=&yt_due=1'))
  assert.ok(text.includes('auth failed') && text.includes('Agent 5 has not run'))
  assert.ok(!/[—–]/.test(text), 'no dashes')
  assert.ok(subject.startsWith('[Infoishai] Briefing'))
  assert.ok(text.includes('past 28 days 3 creators, 0 brands; reaching 28 days within 2 days 1 creator, 0 brands'))
})

check('deal names: a URL company shows as its bare domain; deals with no next date are listed under Needs you now', () => {
  assert.equal(displayCompany('https://www.getastra.com/autonomous-pentesting?utm_source=Youtube&utm_medium=referral', 'B-1'), 'getastra.com')
  assert.equal(displayCompany('https://youmind.com/?ref=2L1247', 'B-1'), 'youmind.com')
  assert.equal(displayCompany('www.Acme.io/pricing', 'B-1'), 'acme.io')
  assert.equal(displayCompany('Astra Security', 'B-1'), 'Astra Security')
  assert.equal(displayCompany(null, 'B-0031'), 'B-0031')
  const { text } = renderBriefing(facts, cfg, { headline: null, notable: [] }, new Date('2026-12-12T16:00:00Z'))
  const need = text.slice(text.indexOf('NEEDS YOU NOW'), text.indexOf('DEALS'))
  assert.ok(need.includes('getastra.com (B-0025): no next step set'))
  assert.ok(!need.includes('Acme (B-0012): no next step'))
  assert.ok(!text.includes('utm_source'))
})

check('vetting: creators on open shortlists with no valid check go under Needs you now; none, no line', () => {
  const need = (f: BriefingFacts) => {
    const { text } = renderBriefing(f, cfg, { headline: null, notable: [] }, new Date('2026-12-12T16:00:00Z'))
    return text.slice(text.indexOf('NEEDS YOU NOW'), text.indexOf('DEALS'))
  }
  assert.ok(need({ ...facts, shortlist_vetting: { creators: 3, shortlists: 1 } }).includes('3 creators on 1 open shortlist with no green or amber vetting check from the last 90 days'))
  assert.ok(!need({ ...facts, shortlist_vetting: { creators: 0, shortlists: 0 } }).includes('vetting'))
  assert.ok(!need(facts).includes('vetting'))
})

const alert = (o: Partial<BriefingAlert>): BriefingAlert => ({ id: 'x', kind: 'brand_reply', lead_type: 'brand', lead_id: 'B-0012', name: 'Acme', from: 'jo@acme.com', mailbox: 'faizan@getinfoishai.com', category: 'question', note: 'Wants a shortlist', created_at: '2026-12-12T10:00:00Z', ...o })

check('alerts: a refused SEO seed lists its errors and proposes nothing', () => {
  const a = alert({ id: 'seed_refused:r1', kind: 'seed_refused', lead_type: null, lead_id: null, name: 'SEO seed', from: null, mailbox: null, category: '2',
    note: 'Source S3 is gone (HTTP 404): https://support.google.com/youtube/answer/1 | Cluster "shorts guide" (line 20): no sources' })
  const r = renderAlert([a], cfg.admin_base_url)
  assert.equal(r.subject, '[Infoishai] SEO seed refused: nothing proposed')
  assert.match(r.text, /after 2 repair rounds, so it proposed nothing/)
  assert.match(r.text, /\n- Source S3 is gone \(HTTP 404\): https:\/\/support\.google\.com\/youtube\/answer\/1\n- Cluster "shorts guide" \(line 20\): no sources\n/)
  assert.match(r.text, /\/admin\/seo\/research/)
  assert.equal(renderAlertDigest([[a], [alert({ id: '9' })]], cfg.admin_base_url).subject, '[Infoishai] 1 brand reply, 1 SEO seed refused')
  const src = readFileSync(new URL('../../src/lib/outreach/briefing.ts', import.meta.url), 'utf8')
  assert.ok(src.includes(".eq('agent', 'seo_research').eq('counts->>kind', 'seed_refused')"), 'read from the research job\'s run rows')
})

check('alerts: one email per sender, the subjects you asked for', () => {
  const groups = groupAlerts([alert({ id: '1' }), alert({ id: '2' }), alert({ id: '3', kind: 'opt_out', lead_type: 'creator', lead_id: 'C-0001', name: 'Sam' })])
  assert.equal(groups.length, 2)
  assert.equal(renderAlert(groups[0], cfg.admin_base_url).subject, '[Infoishai] Brand replied: Acme')
  assert.equal(renderAlert(groups[1], cfg.admin_base_url).subject, '[Infoishai] Opt-out: Sam')
  assert.equal(renderAlertDigest(groups, cfg.admin_base_url).subject, '[Infoishai] 1 brand reply, 1 opt-out')
  // A reply not classified for budget: its own wording, never "asked us to stop".
  const un = renderAlert([alert({ id: '4', kind: 'unclassified', lead_type: 'creator', lead_id: 'C-0002', name: 'Ali' })], cfg.admin_base_url)
  assert.equal(un.subject, '[Infoishai] Check for an opt-out: Ali')
  assert.ok(!un.text.includes('asked us to stop'))
  assert.ok(renderAlertDigest([[alert({ id: '5', kind: 'unclassified', name: 'Ali' })]], cfg.admin_base_url).subject.includes('1 reply to check for an opt-out'))
  assert.equal(noDashes('a — b'), 'a, b')
})

check('refresh pace: the daily cap or the hourly runs, whichever is slower', () => {
  // The 13 Dec dry run: 50 checked, 216 units, 413 + 38 due.
  assert.match(refreshEta({ due_creators: 413, due_brands: 38, checked: 50, quota_used: 216, daily_cap: 2000 }) ?? '', /4\.3 units .* up to 462 leads a day; 451 due = about 10 runs, 1 day$/)
  assert.match(refreshEta({ due_creators: 900, checked: 50, quota_used: 216 }) ?? '', /2 days$/)
  assert.equal(refreshEta({ due_creators: 0, checked: 0 }), null)
})

check('deleted leads backlog: one line with waiting and removed today; a pause holds back only the 12-month soft deletes', () => {
  const base = {
    mode: 'live' as const, youtube: { failing_days: 25, failing_creators: 0, failing_brands: 0, not_found_pending: 0, refresh_failing: 0, unresolvable: 0 },
    due_soon: { days: 30, creators: 0, brands: 0, partners: 0 },
  }
  const run = { id: 'r1', trigger: 'cron', started_at: '2026-12-21T13:00:00Z', live: true, error: null, refreshed: 0, quota_used: 0,
    youtube_stopped: null, youtube_skipped: null, cleared: 3, soft_deleted: 0, hard_deleted: 100 }
  const carry = { ...base, carry_over: true, last_run: { ...run, paused: false, pause_reasons: [] }, deleted_backlog: { waiting: 105, removed_today: 100 } }
  assert.equal(deletedBacklogLine(carry), 'Deleted leads backlog: 105 waiting, 100 removed today.')
  assert.equal(deletedBacklogLine({ ...carry, deleted_backlog: { waiting: 0, removed_today: 0 } }), null, 'nothing to say')
  assert.equal(deletedBacklogLine({ ...carry, carry_over: false }), null, 'before the schema 20 migration')
  const { text } = renderBriefing({ ...facts, retention: carry }, cfg, { headline: 'x', notable: [] }, new Date('2026-12-21T16:00:00Z'))
  assert.ok(text.includes('Deleted leads backlog: 105 waiting, 100 removed today.'))
  assert.ok(!text.includes('Retention paused'), 'a hard-delete backlog never pauses')
  const paused = { ...carry, last_run: { ...run, paused: true, pause_reasons: ['130 soft deletes at 24 months (limit 100)'] } }
  const t2 = renderBriefing({ ...facts, retention: paused }, cfg, { headline: 'x', notable: [] }, new Date('2026-12-21T16:00:00Z')).text
  assert.ok(t2.includes('Retention paused, needs review: 130 soft deletes at 24 months (limit 100). The 24-month soft deletes are on hold; YouTube clears and the deleted leads backlog ran as usual.'))
  assert.ok(!/[—–]/.test(t2), 'no dashes')
})

for (const [name, fn] of asyncChecks) {
  await fn()
  passed++
  console.log(`PASS  ${name}`)
}

check('SEO: one line with clicks and impressions week over week, items waiting, research due after 20 days', () => {
  const seo = { window_end: '2026-12-09', clicks: { this_week: 120, last_week: 100 }, impressions: { this_week: 4000, last_week: 5000 }, waiting: 3, drafts_waiting: 1, seed: { version: 2, age_days: 24, stale: true } }
  const line = seoLine(seo, 'https://infoishai.com')
  assert.ok(line.includes('120 clicks (+20%)') && line.includes('4000 impressions (-20%)'), line)
  assert.ok(line.includes('Waiting: 3 SEO items and 1 blog draft.'), line)
  assert.ok(line.includes('SEO research due: the seed is 24 days old. https://infoishai.com/admin/seo/research'), line)
  const fresh = seoLine({ ...seo, waiting: 0, drafts_waiting: 0, clicks: { this_week: 5, last_week: 0 }, seed: { version: 2, age_days: 3, stale: false } }, 'https://infoishai.com')
  assert.ok(fresh.includes('5 clicks,') && fresh.includes('Nothing waiting.') && !fresh.includes('research due'), fresh)
  const { text } = renderBriefing({ ...facts, seo }, cfg, { headline: null, notable: [] }, new Date('2026-12-12T16:00:00Z'))
  const numbers = text.slice(text.indexOf("\nTODAY'S NUMBERS\n"), text.indexOf('\nNOTABLE REPLIES\n'))
  assert.equal(numbers.split('\n').filter((l) => l.startsWith('- SEO')).length, 1)
  assert.ok(!renderBriefing(facts, cfg, { headline: null, notable: [] }).text.includes('- SEO'))
  assert.ok(!/[\u2014\u2013]/.test(text))
})


check('slot: 21:00 main run, 21:15 check from the clock', () => {
  assert.equal(slotFromClock(new Date('2026-12-12T16:00:30Z')), 'main')
  assert.equal(slotFromClock(new Date('2026-12-12T16:15:05Z')), 'fallback')
  assert.equal(slotFromClock(new Date('2026-12-12T09:20:00Z')), 'main')
})

// delivery as /briefing computes it (cutoDelivery() in src/lib/outreach/cuto-rules.ts, tested by test:outreach)
const delivery = (status: 'confirmed' | 'no_report' | 'no_fetch' | 'fetch_failed' | 'stale' | 'late') => ({
  status, confirmed: status === 'confirmed', delivered_at: status === 'confirmed' ? '2026-12-12T16:02:00Z' : null,
  channel: status === 'confirmed' ? 'muse_app' : null, fetch_run_id: null, detail: status,
})
const fetchOk = { at: '2026-12-12T16:01:00Z', ok: true }

check('slot: before the handover 21:00 sends, 21:15 only retries a missed send', () => {
  const off = { handover_on: false, fetch_today: null, delivery: delivery('no_report'), briefing_sent_today: false }
  assert.deepEqual(decideBriefing('main', off), { send: true, fallback: false, reason: 'Daily briefing' })
  assert.equal(decideBriefing('main', undefined).send, true)
  assert.equal(decideBriefing('fallback', off).send, true)
  assert.equal(decideBriefing('fallback', off).fallback, false)
  assert.equal(decideBriefing('fallback', { ...off, briefing_sent_today: true }).send, false)
})

check('slot: after the handover 21:00 is silent, 21:15 sends the fallback unless delivery is confirmed', () => {
  const on = { handover_on: true, fetch_today: fetchOk, delivery: delivery('no_report'), briefing_sent_today: false }
  assert.equal(decideBriefing('main', on).send, false)
  // Fetch ok + no report: the fallback sends (a fetch at 21:02 followed by a failed delivery).
  const noReport = decideBriefing('fallback', on)
  assert.ok(noReport.send && noReport.fallback, noReport.reason)
  // Fetch ok + report linked to it: no fallback.
  assert.equal(decideBriefing('fallback', { ...on, delivery: delivery('confirmed') }).send, false)
  // Report without a fetch, a failed fetch, a stale packet, a late delivery: the fallback sends.
  for (const st of ['no_fetch', 'fetch_failed', 'stale', 'late'] as const) {
    const d = decideBriefing('fallback', { ...on, fetch_today: st === 'no_fetch' ? null : on.fetch_today, delivery: delivery(st) })
    assert.ok(d.send && d.fallback && d.reason.includes(st), st)
  }
  // Facts not readable: send rather than stay silent.
  assert.ok(decideBriefing('fallback', undefined).send)
  assert.equal(decideBriefing('fallback', { ...on, briefing_sent_today: true }).send, false)
  assert.equal(fallbackSubject('[Infoishai] Briefing 12 Dec: 2 replies'), '[Infoishai] Fallback briefing 12 Dec: 2 replies')
  assert.ok(!/[\u2014\u2013]/.test(noReport.reason))
})

check('top brands: counts, the best 3 with their reasons and the link; no dashes', () => {
  const line = topBrandsLine({
    ready: 12, needs_contacts: 30,
    top: [
      { lead_id: 'B-0012', company: 'https://acme.io', score: 55, reason: 'Sponsors creators: 2 sightings, latest 2026-12-01; Y Combinator W24' },
      { lead_id: 'B-0013', company: 'Beta', score: 40, reason: 'Sponsors creators: 1 sighting, latest 2026-12-20' },
      { lead_id: 'B-0014', company: 'Gamma', score: 30, reason: 'Raised money (Seed), announced 2026-12-02' },
      { lead_id: 'B-0015', company: 'Delta', score: 10, reason: 'Y Combinator' },
    ],
  }, 'https://infoishai.com')
  assert.ok(line.startsWith('- Top brands to contact: 12 ready, 30 need contacts.'))
  assert.ok(line.includes('acme.io (B-0012, 55: Sponsors creators') && line.includes('Gamma (B-0014') && !line.includes('Delta'), 'best 3 only')
  assert.ok(line.endsWith('https://infoishai.com/admin/outreach/brands/top'))
  assert.ok(!/[\u2014\u2013]/.test(line))
  assert.equal(topBrandsLine({ ready: 0, needs_contacts: 4, top: [] }, 'https://x.com'), '- Top brands to contact: 0 ready, 4 need contacts. https://x.com/admin/outreach/brands/top')
})

check('discovery line: suggestions, the Check queue, checks and requests; no dashes', () => {
  const line = discoveryLine({ pending_checks: 6, passed: 2, failed: 1, suggested: { creator: 12, brand: 1 }, open_requests: 2, backup_open: true }, 'https://infoishai.com')
  assert.equal(line, '- Cuto found: 12 creators, 1 brand. 6 creators waiting in the Check queue. Checked today: 2 passed, 1 failed. 2 open creator requests. https://infoishai.com/admin/outreach/discovery')
  const quiet = discoveryLine({ pending_checks: 0, passed: 0, failed: 0, suggested: { creator: 0, brand: 0 }, open_requests: 0, backup_open: true }, 'https://x.com')
  assert.equal(quiet, '- Cuto found: 0 creators, 0 brands. 0 creators waiting in the Check queue. https://x.com/admin/outreach/discovery')
  assert.ok(!/[\u2014\u2013]/.test(line))
})

check('briefing: Agent 5 errors grouped by cause, stuck messages listed', () => {
  assert.equal(causeList({ network: 1, 'grammar too large': 13 }), ': grammar too large 13, network 1')
  assert.equal(causeList(undefined), '')
  const run = { ...facts.runs[0], errors: 14, error_causes: { network: 1, 'grammar too large': 13 }, stuck_skipped: 2 }
  const { text } = renderBriefing({ ...facts, runs: [run] }, cfg, { headline: null, notable: [] }, new Date('2026-12-12T16:00:00Z'))
  assert.ok(text.includes('ended partial (14 errors: grammar too large 13, network 1).'), text)
  assert.ok(text.includes('moved past 2 messages that failed 3 runs in a row: read them on Approvals.'))
})

check('alerts: Anthropic credit or key problems in any run alert at once', () => {
  const credit = '400 Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.'
  assert.equal(anthropicProblem(null, { error_causes: { 'API credit used up': 11 } }), 'credit')
  assert.equal(anthropicProblem(null, { error_samples: [{ error: credit }] }), 'credit')
  assert.equal(anthropicProblem(credit, {}), 'credit', 'a run that ended error')
  assert.equal(anthropicProblem(null, { errors: ['401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}'] }), 'key')
  assert.equal(anthropicProblem(null, { error_causes: { 'grammar too large': 3 }, unmatched_senders: [{ subject: 'Your credit balance is too low' }] }), null, 'message subjects never count')
  assert.equal(anthropicProblem(null, null), null)
  const a = alert({ id: 'anthropic:r1', kind: 'anthropic', lead_type: null, lead_id: null, name: 'outreach', from: null, mailbox: null, category: 'credit', note: anthropicProblemNote('credit') })
  const r = renderAlert([a], cfg.admin_base_url)
  assert.equal(r.subject, '[Infoishai] Anthropic credit/API problem')
  assert.match(r.text, /^Agent 5 failed on used-up Anthropic credit\./)
  assert.match(r.text, /Plans & Billing/)
  assert.ok(!/[—–]/.test(r.text))
  assert.match(renderAlertDigest([[a], [alert({ id: '9' })]], cfg.admin_base_url).subject, /Anthropic credit\/API problem/)
  const src = readFileSync(new URL('../../src/lib/outreach/briefing.ts', import.meta.url), 'utf8')
  assert.ok(src.includes("kind: 'anthropic'") && src.includes("anthropicProblem(r.error"), 'loadBriefingAlerts reads every agent run')
})

console.log(`\n${passed} passed`)
