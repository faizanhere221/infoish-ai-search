// Agent 7 (daily briefing and instant alerts). Read-only on the CRM: it
// reads one summary route and records its own runs. It sends email only to
// BRIEFING_RECIPIENT, from the alerts mailbox, through lib/mailer.ts.
//
//   npm run briefing                 today's briefing (Railway cron 0,15 16 * * * UTC = 21:00 and 21:15 PKT;
//                                    the slot comes from the clock, see slot.ts: after the Cuto handover
//                                    21:00 sends nothing and 21:15 sends the fallback when Cuto did not fetch)
//   npm run briefing:dry             print today's briefing, send nothing, record nothing
//   npm run briefing:alerts          email new brand replies / opt-outs since the last alerts run
// Options: --date 2026-12-12 (briefing for that PKT day)  --no-llm (no model call)
//          --slot main|fallback (instead of the clock)
//          --dry-run with --alerts prints the alerts and keeps the cursor.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { AdminApi } from '../lib/api.ts'
import { Claude } from '../lib/claude.ts'
import { Ledger } from '../lib/ledger.ts'
import { loadBriefingConfig, type BriefingConfig } from '../lib/config.ts'
import { AGENTS_DIR, REPO_DIR, loadEnv, requireEnv } from '../lib/env.ts'
import { checkRecipient, createOwnerMailer, type OwnerMailer } from '../lib/mailer.ts'
import { fallbackNotable, groupAlerts, renderRetention, type RetentionPreview, noDashes, renderAlert, renderAlertDigest, renderBriefing, type ModelLines } from './render.ts'
import { decideBriefing, FALLBACK_NOTE, fallbackSubject, slotFromClock, type BriefingSlot } from './slot.ts'
import type { BriefingAlert, BriefingFacts } from './types.ts'

interface Args { dryRun: boolean; alerts: boolean; noLlm: boolean; date: string | null; retention: boolean; youtube: boolean; slot: BriefingSlot | null }

function parseArgs(argv: string[]): Args {
  const a: Args = { dryRun: false, alerts: false, noLlm: false, date: null, retention: false, youtube: false, slot: null }
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]
    if (k === '--dry-run') {a.dryRun = true}
    else if (k === '--alerts') {a.alerts = true}
    else if (k === '--no-llm') {a.noLlm = true}
    else if (k === '--retention') {a.retention = true}
    else if (k === '--youtube') {a.youtube = true}
    else if (k === '--slot') {
      const v = argv[++i] ?? ''
      if (v !== 'main' && v !== 'fallback') {throw new Error('--slot is main or fallback')}
      a.slot = v
    } else if (k === '--date') {
      const v = argv[++i] ?? ''
      if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) {throw new Error('--date needs a date like 2026-12-12')}
      a.date = v
    } else {throw new Error(`Unknown option ${k}`)}
  }
  if (a.slot && a.alerts) {throw new Error('--slot is for the briefing, not --alerts')}
  if (a.date && a.alerts) {throw new Error('--date is for the briefing, not --alerts')}
  if (a.retention && !a.dryRun) {throw new Error('--retention is for dry runs (it prints the retention job dry run)')}
  if (a.youtube && !a.retention) {throw new Error('--youtube goes with --retention (the dry run asks the YouTube API, writes nothing)')}
  return a
}

const karachiToday = () => new Date(Date.now() + 5 * 3_600_000).toISOString().slice(0, 10)

const linesSchema = z.object({
  headline: z.string().describe('One short line on what matters most today'),
  notable: z.array(z.string()).describe('At most 5 lines: who replied, what they said, what the agent did'),
})

type Cursor = { alerts_since?: string }

// Thrown when this slot sends nothing: the run still finishes ok and keeps the cursor.
class SkipBriefing extends Error {}

function readDoc(rel: string): string {
  return readFileSync(join(REPO_DIR, rel), 'utf8')
}

// Refuse to start when the recipient or the sending mailbox is not safe.
function makeMailer(cfg: BriefingConfig): OwnerMailer {
  const from = cfg.email.from.toLowerCase()
  if (!cfg.own_domains.includes(from.slice(from.indexOf('@') + 1))) {throw new Error(`email.from ${from} is not one of our domains`)}
  const check = checkRecipient(process.env.BRIEFING_RECIPIENT, cfg.own_domains, [from])
  if (!check.ok) {throw new Error(`Refusing to start: ${check.error}`)}
  const apiKey = process.env.RESEND_API_KEY?.trim()
  if (!apiKey) {throw new Error('Refusing to start: set RESEND_API_KEY in agents/.env.local')}
  return createOwnerMailer({ from, apiKey, recipient: check.address, timeoutMs: cfg.email.send_timeout_ms })
}

async function main() {
  loadEnv()
  const args = parseArgs(process.argv.slice(2))
  const cfg = loadBriefingConfig()
  if (!cfg.enabled) {console.log('Agent 7 is switched off in briefing/config.yaml (enabled: false).'); return}

  // Every run reads the playbook and the admin map first.
  const system = [
    readFileSync(join(AGENTS_DIR, 'briefing', 'prompt.md'), 'utf8'),
    `# docs/playbook.md\n\n${readDoc('docs/playbook.md')}`,
    `# docs/agent-admin-map.md\n\n${readDoc('docs/agent-admin-map.md')}`,
  ].join('\n\n---\n\n')

  const api = new AdminApi(process.env.INFOISHAI_API_URL || 'http://localhost:3000', requireEnv('AGENT_BRIEFING_KEY'))
  // A dry run sends nothing; it still says when sending would be refused.
  let mailer: OwnerMailer | null = null
  if (args.dryRun) {
    const check = checkRecipient(process.env.BRIEFING_RECIPIENT, cfg.own_domains, [cfg.email.from])
    if (!check.ok) {console.warn(`Note: a live run would refuse to start: ${check.error}`)}
    else if (!process.env.RESEND_API_KEY?.trim()) {console.warn('Note: a live run would refuse to start: set RESEND_API_KEY')}
  } else {
    mailer = makeMailer(cfg)
  }

  // The saved alerts cursor: needed by alerts runs (dry ones too) and by live
  // briefing runs, which carry it forward. A dry briefing needs no run history.
  const latest = args.alerts || !args.dryRun ? (await api.latestRun()).run : null
  const prevCursor = (latest?.cursor ?? {}) as Cursor
  const run = args.dryRun ? null : (await api.startRun(true, { budget_usd: cfg.budget.monthly_usd, mode: args.alerts ? 'alerts' : 'briefing' })).run
  const counts: Record<string, unknown> = { mode: args.alerts ? 'alerts' : 'briefing', emails_sent: 0, budget_usd: cfg.budget.monthly_usd }
  // Cost ledger: the headline call reserves in the outreach lane first. A
  // refusal only means plain lines; the briefing and alerts never wait for budget.
  const ledger = new Ledger(api, 'outreach', () => run?.id ?? null, !!run)
  const gate = { reserve: (step: string, est: Parameters<Ledger['reserve']>[1]) => ledger.reserve(step, est), settle: ledger.settle.bind(ledger) }
  let cursor: Cursor = { ...prevCursor }
  let claude: Claude | null = null
  let fatal: string | null = null

  try {
    if (args.alerts) {
      cursor = await alerts(api, cfg, mailer, prevCursor, counts, args.dryRun)
    } else {
      const got = await api.briefing<BriefingFacts, RetentionPreview>(args.date ?? karachiToday(), args.retention, args.youtube)
      const facts = got.briefing
      const slot = args.slot ?? slotFromClock(new Date())
      const decision = decideBriefing(slot, facts.cuto)
      counts.slot = slot
      counts.fallback = decision.fallback
      console.log(`Slot ${slot}: ${decision.reason}`)
      if (!decision.send && !args.dryRun) {
        counts.skipped = decision.reason
        counts.pending_approvals = facts.approvals.pending
        throw new SkipBriefing()
      }
      let lines: ModelLines = { headline: null, notable: fallbackNotable(facts) }
      if (!args.noLlm && facts.notable.length + facts.approvals.pending > 0) {
        claude = new Claude({ models: { classify: cfg.model, extract: cfg.model, draft: cfg.model } }, system, requireEnv('ANTHROPIC_API_KEY'), run ? gate : null)
        try {
          const l = await claude.run('classify', linesSchema, [
            'Write the headline and the notable-reply lines for today\'s briefing from these facts only.',
            'Brand replies and opt-outs first. At most 5 notable lines, one per sender: who, what they said, what the agent did.',
            `<facts>\n${JSON.stringify({ date: facts.date, approvals: facts.approvals, deals: facts.deals, today: facts.today, notable: facts.notable })}\n</facts>`,
          ].join('\n\n'))
          lines = { headline: noDashes(l.headline.trim()).slice(0, 200) || null, notable: l.notable.slice(0, 5).map((x) => noDashes(x.trim()).slice(0, 300)).filter(Boolean) }
        } catch (err) {
          console.warn(`Model lines failed, using plain lines: ${err instanceof Error ? err.message : err}`)
        }
        counts.ledger_reserved = ledger.reserved
        counts.ledger_deferred = ledger.deferred
        counts.ledger_settle_errors = ledger.settleErrors
      }
      const rendered = renderBriefing(facts, cfg, lines)
      const subject = decision.fallback ? fallbackSubject(rendered.subject) : rendered.subject
      const text = decision.fallback ? `${FALLBACK_NOTE}

${rendered.text}` : rendered.text
      if (args.dryRun || !mailer) {
        console.log(`To: ${process.env.BRIEFING_RECIPIENT || '(BRIEFING_RECIPIENT not set)'}\nFrom: ${cfg.email.from}\nSubject: ${subject}\n\n${text}`)
        if (args.retention) {console.log(renderRetention(facts, got.retention))}
      } else {
        if (facts.briefing_emails_today >= cfg.email.max_emails_per_day) {throw new Error(`${cfg.email.from} reached its limit of ${cfg.email.max_emails_per_day} emails today`)}
        await mailer.sendToOwner(subject, text)
        counts.emails_sent = 1
        console.log(`Briefing sent to ${mailer.recipient}.`)
      }
      counts.pending_approvals = facts.approvals.pending
    }
  } catch (err) {
    if (!(err instanceof SkipBriefing)) {fatal = err instanceof Error ? err.message : String(err)}
  } finally {
    mailer?.close()
  }

  const cost = claude?.cost() ?? 0
  if (claude) {console.log(`Tokens: ${JSON.stringify(claude.tokens)}  Cost: $${cost.toFixed(4)}`)}
  if (!run && claude && cost > 0) {
    try {
      await api.recordDryRun({ ...counts, tokens: claude.tokens, dry_run: true }, cost, fatal)
    } catch (err) {
      console.warn(`Could not record the dry run's cost: ${err instanceof Error ? err.message : err}`)
    }
  }
  if (run) {
    await api.finishRun(run.id, {
      status: fatal ? 'error' : 'ok',
      counts: { ...counts, tokens: claude?.tokens ?? {} },
      cursor: fatal ? undefined : (cursor as Record<string, unknown>),
      cost_usd: cost,
      error: fatal,
    })
  }
  if (fatal) {
    console.error(`Run failed: ${fatal}`)
    process.exitCode = 1
  }
}

// New brand replies and opt-outs since the last alerts run, one email per
// sender (a summary email when there are many or the daily limit is near).
// The first run starts from now: no backlog.
async function alerts(api: AdminApi, cfg: BriefingConfig, mailer: OwnerMailer | null, prev: Cursor, counts: Record<string, unknown>, dry: boolean): Promise<Cursor> {
  const startedAt = new Date().toISOString()
  if (!prev.alerts_since) {
    console.log('First alerts run: alerts start from now (nothing older is sent).')
    counts.alerts_sent = 0
    return { ...prev, alerts_since: startedAt }
  }
  const { alerts: found, briefing_emails_today: sentToday } = await api.briefingAlerts<BriefingAlert>(prev.alerts_since)
  const groups = groupAlerts(found)
  counts.alerts_found = groups.length
  if (groups.length === 0) {
    console.log('No new brand replies or opt-outs.')
    return prev
  }
  const base = cfg.admin_base_url
  // Keep one email of today's limit for the 21:00 briefing.
  const room = cfg.email.max_emails_per_day - 1 - sentToday
  const emails = groups.length > cfg.max_alerts_per_run || groups.length > room
    ? [renderAlertDigest(groups, base)]
    : groups.map((g) => renderAlert(g, base))
  if (room < 1 && !dry) {throw new Error(`${cfg.email.from} is at its daily limit (${sentToday} sent); alerts wait for tomorrow`)}
  for (const e of emails) {
    if (dry || !mailer) {console.log(`\nSubject: ${e.subject}\n${e.text}`); continue}
    await mailer.sendToOwner(e.subject, e.text)
    counts.emails_sent = Number(counts.emails_sent) + 1
  }
  counts.alerts_sent = dry ? 0 : emails.length
  const newest = found.reduce((m, a) => (a.created_at > m ? a.created_at : m), prev.alerts_since)
  console.log(`${dry ? 'Would send' : 'Sent'} ${emails.length} alert email(s) for ${groups.length} sender(s).`)
  return dry ? prev : { ...prev, alerts_since: newest }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err)
  process.exitCode = 1
})
