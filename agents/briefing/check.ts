// Agent 7 pure checks: npm run briefing:check (no network, no email).
import assert from 'node:assert/strict'
import { checkRecipient, cleanSubject } from '../lib/mailer.ts'
import { loadBriefingConfig } from '../lib/config.ts'
import { groupAlerts, noDashes, renderAlert, renderAlertDigest, renderBriefing } from './render.ts'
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

const cfg = loadBriefingConfig()
check('config: sends only from alerts@getinfoishai.com, an own domain', () => {
  assert.equal(cfg.smtp.from, 'alerts@getinfoishai.com')
  assert.ok(cfg.own_domains.includes('getinfoishai.com'))
})

const facts: BriefingFacts = {
  date: '2026-12-12', day_start: '', day_end: '', generated_at: '2026-12-12T16:00:00Z',
  approvals: { pending: 3, by_type: { reply: 2, status_change: 1 }, by_priority: { urgent: 1, normal: 2 }, oldest_pending_at: '2026-12-11T10:00:00Z', open_questions: 0,
    items: [{ id: 'a1', type: 'status_change', priority: 'urgent', agent: 'outreach', lead_type: 'brand', lead_id: 'B-0012', name: 'Acme', note: 'Brand replied — wants a call', created_at: '2026-12-12T09:00:00Z' }] },
  learnings_new: 2, youtube_due: { creators: 4, brands: 0, cutoff: '' },
  deals: [{ lead_id: 'B-0012', company: 'Acme', status: 'call_booked', owner: 'Faizan', contact: 'Jo', follow_up_date: '2026-12-14', last_activity_at: null }],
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
})

const alert = (o: Partial<BriefingAlert>): BriefingAlert => ({ id: 'x', kind: 'brand_reply', lead_type: 'brand', lead_id: 'B-0012', name: 'Acme', from: 'jo@acme.com', mailbox: 'faizan@getinfoishai.com', category: 'question', note: 'Wants a shortlist', created_at: '2026-12-12T10:00:00Z', ...o })

check('alerts: one email per sender, the subjects you asked for', () => {
  const groups = groupAlerts([alert({ id: '1' }), alert({ id: '2' }), alert({ id: '3', kind: 'opt_out', lead_type: 'creator', lead_id: 'C-0001', name: 'Sam' })])
  assert.equal(groups.length, 2)
  assert.equal(renderAlert(groups[0], cfg.admin_base_url).subject, '[Infoishai] Brand replied: Acme')
  assert.equal(renderAlert(groups[1], cfg.admin_base_url).subject, '[Infoishai] Opt-out: Sam')
  assert.equal(renderAlertDigest(groups, cfg.admin_base_url).subject, '[Infoishai] 1 brand reply, 1 opt-out')
  assert.equal(noDashes('a — b'), 'a, b')
})

console.log(`\n${passed} passed`)
