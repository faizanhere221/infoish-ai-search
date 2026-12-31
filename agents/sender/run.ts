// The PC sender: npm run sender (Windows Task Scheduler, every 10 minutes;
// docs/sending-domains.md). One pass:
//   1. reports anything a crashed run left in the journal
//   2. asks the app to draft the next emails into Approvals (plan)
//   3. claims the approved emails due now and sends each through the
//      mailbox's Hostinger SMTP (587, STARTTLS), copies it to Sent, reports it
//   4. the homepage fit check, when FIT_AGENT_KEY is set and the switch is on
// It never picks a recipient, a mailbox, a time or a word: the claim does.
// --dry: reads the status and the fit list, sends nothing, writes nothing.
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { ImapFlow } from 'imapflow'
import nodemailer from 'nodemailer'
import MailComposer from 'nodemailer/lib/mail-composer'
import { parse } from 'yaml'
import { z } from 'zod'
import { AdminApi, ApiError } from '../lib/api.ts'
import { BudgetDeferred, Claude } from '../lib/claude.ts'
import { AGENTS_DIR, imapPasswordVar, loadEnv, requireEnv } from '../lib/env.ts'
import { Ledger } from '../lib/ledger.ts'
import { robotsAllows } from '../seo/rules.ts'
import {
  classifySmtpError, displayName, listUnsubscribe, makeMessageId, pageFacts, productLine, pruneJournal, recoverActions, sameSite, smtpPasswordVar,
  type JournalEntry, type SendOutcome,
} from './rules.ts'

const DIR = join(AGENTS_DIR, 'sender')
const LOCK = join(DIR, '.lock')
const JOURNAL = join(DIR, '.journal.json')
const LOCK_STALE_MS = 30 * 60_000

const configSchema = z.object({
  agent: z.literal('sender'),
  smtp: z.object({ host: z.string().min(1), port: z.number().int(), timeout_ms: z.number().int().min(5000).max(120_000) }),
  imap: z.object({ host: z.string().min(1), port: z.number().int() }),
  claim_limit: z.number().int().min(1).max(10),
  fit: z.object({
    pages_per_run: z.number().int().min(0).max(10),
    pace_ms: z.number().int().min(3000),
    max_bytes: z.number().int().min(100_000).max(5_000_000),
    timeout_ms: z.number().int().min(3000).max(60_000),
    user_agent: z.string().min(1),
    model: z.object({ model: z.string().min(1), effort: z.enum(['low', 'medium', 'high']), max_tokens: z.number().int().min(100).max(4000) }),
  }),
})
type Config = z.infer<typeof configSchema>

interface ClaimedSend {
  id: string
  claim_token: string
  stream: string
  kind: 'first' | 'follow_up'
  mailbox_id: string
  from: string
  from_name: string | null
  to: string
  to_name: string | null
  subject: string
  body: string
  in_reply_to: string | null
  claim_expires_at: string
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 400)

// ─── Lock and journal ────────────────────────────────────────────────────────

function takeLock(): boolean {
  if (existsSync(LOCK)) {
    const at = Number(readFileSync(LOCK, 'utf8').split(' ')[1] ?? 0)
    if (Date.now() - at < LOCK_STALE_MS) {return false}
  }
  writeFileSync(LOCK, `${process.pid} ${Date.now()}`)
  return true
}

function readJournal(): JournalEntry[] {
  if (!existsSync(JOURNAL)) {return []}
  try { return JSON.parse(readFileSync(JOURNAL, 'utf8')) as JournalEntry[] } catch { return [] }
}

// Written to a temp file and renamed, so a crash mid-write never leaves half a journal.
function writeJournal(entries: JournalEntry[]): void {
  const tmp = `${JOURNAL}.tmp`
  writeFileSync(tmp, JSON.stringify(entries, null, 1))
  renameSync(tmp, JOURNAL)
}

function upsertJournal(entry: JournalEntry): void {
  const all = readJournal().filter((e) => e.id !== entry.id)
  all.push(entry)
  writeJournal(all)
}

// ─── Sending ─────────────────────────────────────────────────────────────────

function passwordFor(address: string): string | null {
  return process.env[smtpPasswordVar(address)] || process.env[imapPasswordVar(address)] || null
}

async function buildRaw(s: ClaimedSend, messageId: string): Promise<Buffer> {
  const mail = new MailComposer({
    from: { name: displayName(s.from_name, s.from), address: s.from },
    to: s.to_name ? { name: s.to_name.replace(/["<>\r\n]/g, ''), address: s.to } : s.to,
    subject: s.subject,
    text: s.body,
    messageId,
    date: new Date(),
    ...(s.in_reply_to ? { inReplyTo: s.in_reply_to, references: [s.in_reply_to] } : {}),
    headers: { 'List-Unsubscribe': listUnsubscribe(s.from) },
  })
  return await new Promise<Buffer>((resolve, reject) => mail.compile().build((err, msg) => (err ? reject(err) : resolve(msg))))
}

// A copy in the mailbox's Sent folder, so the team sees it and Agent 5 threads the reply. A failure only counts.
async function copyToSent(cfg: Config, address: string, password: string, raw: Buffer): Promise<void> {
  const client = new ImapFlow({ host: cfg.imap.host, port: cfg.imap.port, secure: cfg.imap.port === 993, auth: { user: address, pass: password }, logger: false })
  await client.connect()
  try {
    const list = await client.list()
    const sent = (list.find((f) => f.specialUse === '\\Sent') ?? list.find((f) => /^(sent|sent items|sent messages|sent mail)$/i.test(f.name)))?.path
    if (!sent) {throw new Error('no Sent folder')}
    await client.append(sent, raw, ['\\Seen'])
  } finally {
    await client.logout().catch(() => undefined)
  }
}

async function report(api: AdminApi, id: string, body: { claim_token: string; outcome: SendOutcome; message_id?: string | null; smtp_response?: string | null; error?: string | null }) {
  return api.request<{ result: unknown }>('POST', `/sending/sends/${encodeURIComponent(id)}/result`, body)
}

async function sendOne(api: AdminApi, cfg: Config, s: ClaimedSend, counts: Record<string, number>): Promise<void> {
  const password = passwordFor(s.from)
  if (!password) {
    // Nothing went: back to the queue, and the person sees why on the Sending page.
    await report(api, s.id, { claim_token: s.claim_token, outcome: 'retry', error: `no ${smtpPasswordVar(s.from)} on this PC` })
    counts.no_password = (counts.no_password ?? 0) + 1
    return
  }
  const messageId = makeMessageId(s.id, s.from, randomBytes(6).toString('hex'))
  upsertJournal({ id: s.id, claim_token: s.claim_token, stage: 'claimed', at: new Date().toISOString() })
  const transport = nodemailer.createTransport({
    host: cfg.smtp.host, port: cfg.smtp.port, secure: false, requireTLS: true,
    auth: { user: s.from, pass: password },
    connectionTimeout: cfg.smtp.timeout_ms, greetingTimeout: cfg.smtp.timeout_ms, socketTimeout: cfg.smtp.timeout_ms,
  })
  let outcome: SendOutcome
  let smtpResponse: string | null = null
  let error: string | null = null
  let raw: Buffer | null = null
  try {
    await transport.verify()
  } catch (err) {
    outcome = classifySmtpError(err as object, 'verify')
    error = errText(err)
    upsertJournal({ id: s.id, claim_token: s.claim_token, stage: 'sent', outcome, error, at: new Date().toISOString() })
    await report(api, s.id, { claim_token: s.claim_token, outcome, error })
    upsertJournal({ id: s.id, claim_token: s.claim_token, stage: 'done', outcome, at: new Date().toISOString() })
    counts[outcome] = (counts[outcome] ?? 0) + 1
    transport.close()
    return
  }
  try {
    raw = await buildRaw(s, messageId)
    const info = await transport.sendMail({ envelope: { from: s.from, to: [s.to] }, raw })
    smtpResponse = String(info.response ?? '').slice(0, 500)
    outcome = (info.rejected ?? []).length > 0 ? 'rejected' : 'sent'
  } catch (err) {
    outcome = classifySmtpError(err as object, 'send')
    error = errText(err)
    smtpResponse = typeof (err as { response?: unknown }).response === 'string' ? String((err as { response: string }).response).slice(0, 500) : null
  } finally {
    transport.close()
  }
  // The SMTP result is on disk before it is reported: a crash here reports it next run.
  upsertJournal({ id: s.id, claim_token: s.claim_token, stage: 'sent', outcome, message_id: outcome === 'sent' ? messageId : null, smtp_response: smtpResponse, error, at: new Date().toISOString() })
  if (outcome === 'sent' && raw) {
    try { await copyToSent(cfg, s.from, password, raw) } catch (err) {
      counts.sent_copy_failed = (counts.sent_copy_failed ?? 0) + 1
      console.warn(`Sent copy failed for ${s.id}: ${errText(err)}`)
    }
  }
  await report(api, s.id, { claim_token: s.claim_token, outcome, message_id: outcome === 'sent' ? messageId : null, smtp_response: smtpResponse, error })
  upsertJournal({ id: s.id, claim_token: s.claim_token, stage: 'done', outcome, at: new Date().toISOString() })
  counts[outcome] = (counts[outcome] ?? 0) + 1
}

async function recover(api: AdminApi, counts: Record<string, number>): Promise<void> {
  const entries = readJournal()
  for (const a of recoverActions(entries)) {
    try {
      await report(api, a.id, { claim_token: a.claim_token, outcome: a.outcome, message_id: a.message_id, smtp_response: a.smtp_response, error: a.error })
      counts.recovered = (counts.recovered ?? 0) + 1
    } catch (err) {
      // 409: the app already has a result (or the claim moved on). Nothing more to tell it.
      if (!(err instanceof ApiError && (err.status === 409 || err.status === 404))) {throw err}
    }
    upsertJournal({ id: a.id, claim_token: a.claim_token, stage: 'done', outcome: a.outcome, at: new Date().toISOString() })
  }
  writeJournal(pruneJournal(readJournal(), new Date()))
}

// ─── Homepage fit check ──────────────────────────────────────────────────────

const fitSchema = z.object({
  category: z.enum(['ai', 'saas', 'devtool', 'security', 'data', 'productivity', 'other_tech', 'not_tech', 'unclear']),
  fit: z.boolean(),
  reason: z.string().max(300),
})

async function fetchLimited(url: string, cfg: Config, accept: string): Promise<{ status: number; url: string; text: string | null }> {
  const ctl = new AbortController()
  const t = setTimeout(() => ctl.abort(), cfg.fit.timeout_ms)
  try {
    const res = await fetch(url, { headers: { 'User-Agent': cfg.fit.user_agent, Accept: accept }, redirect: 'follow', signal: ctl.signal })
    if (!res.ok || !res.body) {return { status: res.status, url: res.url || url, text: null }}
    const reader = res.body.getReader()
    const chunks: Uint8Array[] = []
    let size = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {break}
      size += value.length
      if (size > cfg.fit.max_bytes) {await reader.cancel(); break}
      chunks.push(value)
    }
    return { status: res.status, url: res.url || url, text: Buffer.concat(chunks).toString('utf8') }
  } finally {
    clearTimeout(t)
  }
}

async function fitCheck(cfg: Config, dry: boolean): Promise<Record<string, unknown>> {
  const key = process.env.FIT_AGENT_KEY
  if (!key || cfg.fit.pages_per_run === 0) {return { skipped: 'no FIT_AGENT_KEY' }}
  const api = new AdminApi(process.env.INFOISHAI_API_URL || 'http://localhost:3000', key)
  const next = await api.request<{ on: boolean; left: number; items: { lead_id: string; company: string | null; url: string }[] }>('GET', `/sending/fit/next?limit=${cfg.fit.pages_per_run}`)
  if (!next.on || next.items.length === 0) {return { on: next.on, left: next.left, checked: 0 }}
  if (dry) {
    for (const i of next.items) {console.log(`Would read ${i.url} (${i.lead_id} ${i.company ?? ''})`)}
    return { on: true, left: next.left, would_check: next.items.length }
  }
  const run = (await api.startRun(true, { mode: 'fit_check' })).run
  const ledger = new Ledger(api, 'discovery', () => run.id, true)
  const gate = { reserve: (step: string, est: Parameters<Ledger['reserve']>[1]) => ledger.reserve(step, est), settle: ledger.settle.bind(ledger) }
  const system = readFileSync(join(DIR, 'prompt.md'), 'utf8')
  const m = cfg.fit.model
  const claude = new Claude({ models: { classify: m, extract: m, draft: m } }, system, requireEnv('ANTHROPIC_API_KEY'), gate, 'fit_check')
  const counts: Record<string, number> = { checked: 0, fit: 0, not_fit: 0, unclear: 0, unreadable: 0, robots_blocked: 0, deferred: 0 }
  const results: Record<string, unknown>[] = []
  let error: string | null = null
  try {
    for (const [n, item] of next.items.entries()) {
      if (n > 0) {await sleep(cfg.fit.pace_ms)}
      const origin = new URL(item.url).origin
      const robots = await fetchLimited(`${origin}/robots.txt`, cfg, 'text/plain')
      if (robots.status >= 500 || robots.status === 0) {counts.unreadable += 1; results.push({ lead_id: item.lead_id, url: item.url, http_status: robots.status, outcome: 'unreadable' }); continue}
      if (!robotsAllows(robots.text, cfg.fit.user_agent, '/')) {counts.robots_blocked += 1; results.push({ lead_id: item.lead_id, url: item.url, outcome: 'robots_blocked' }); continue}
      await sleep(Math.min(cfg.fit.pace_ms, 3000))
      let page: Awaited<ReturnType<typeof fetchLimited>>
      try { page = await fetchLimited(item.url, cfg, 'text/html') } catch { counts.unreadable += 1; results.push({ lead_id: item.lead_id, url: item.url, outcome: 'unreadable' }); continue }
      const final = sameSite(item.url, page.url) ? page.url : null
      if (!page.text || !final) {counts.unreadable += 1; results.push({ lead_id: item.lead_id, url: item.url, http_status: page.status, outcome: 'unreadable' }); continue}
      const facts = pageFacts(page.text)
      const line = productLine(facts, item.company)
      let verdict: z.infer<typeof fitSchema>
      try {
        verdict = await claude.run('classify', fitSchema, `<page>\n${JSON.stringify({ company: item.company, ...facts })}\n</page>`, [], { step: 'fit_classify' })
      } catch (err) {
        if (err instanceof BudgetDeferred) {counts.deferred += 1; break}
        throw err
      }
      const outcome = verdict.category === 'not_tech' ? 'not_fit' : verdict.category === 'unclear' || !verdict.fit ? 'unclear' : 'fit'
      counts.checked += 1
      counts[outcome] += 1
      results.push({
        lead_id: item.lead_id, url: item.url, final_url: final, http_status: page.status, outcome, category: verdict.category,
        product_line: line?.text ?? null, line_source: line?.source ?? null, model: m.model,
        og_site_name: facts.og_site_name?.slice(0, 300) ?? null, page_title: facts.title?.slice(0, 300) ?? null,
      })
    }
    if (results.length) {await api.request('POST', '/sending/fit/results', { results })}
  } catch (err) {
    error = errText(err)
  } finally {
    await api.finishRun(run.id, { status: error ? 'error' : 'ok', counts: { mode: 'fit_check', ...counts, ledger_reserved: ledger.reserved, ledger_deferred: ledger.deferred }, cost_usd: 0, error })
  }
  return { ...counts, error }
}

// ─── Main ────────────────────────────────────────────────────────────────────

async function main() {
  loadEnv()
  const dry = process.argv.includes('--dry')
  const noFit = process.argv.includes('--no-fit')
  const fitOnly = process.argv.includes('--fit-only')
  const cfg = configSchema.parse(parse(readFileSync(join(DIR, 'config.yaml'), 'utf8')))
  if (!dry && !takeLock()) {console.log('Another sender run is still going: skipped.'); return}
  try {
    if (!fitOnly) {await sendPass(cfg, dry)}
    if (!noFit) {
      const fit = await fitCheck(cfg, dry)
      console.log(`Fit check: ${JSON.stringify(fit)}`)
    }
  } finally {
    if (!dry) {rmSync(LOCK, { force: true })}
  }
}

async function sendPass(cfg: Config, dry: boolean) {
  const api = new AdminApi(process.env.INFOISHAI_API_URL || 'http://localhost:3000', requireEnv('SENDER_AGENT_KEY'))
  const { status } = await api.request<{ status: { paused: unknown; gate: { ok: boolean }; modes: Record<string, string>; counts: Record<string, number>; capacity: Record<string, number> } }>('GET', '/sending/status')
  console.log(`Sending: modes ${JSON.stringify(status.modes)}, gate ${status.gate.ok ? 'passed' : 'not passed'}${status.paused ? ', PAUSED' : ''}, approved ${status.counts.approved}, capacity ${status.capacity.total}`)
  if (dry) {return}
  const counts: Record<string, number> = {}
  const run = (await api.startRun(false, { mode: 'send' })).run
  let error: string | null = null
  try {
    await recover(api, counts)
    if (!status.paused && status.gate.ok) {
      const plan = await api.request<{ plan: { drafted: number; capped: number } }>('POST', '/sending/plan')
      counts.drafted = plan.plan.drafted
      counts.capped = plan.plan.capped
      const claim = await api.request<{ paused?: boolean; sends?: ClaimedSend[]; skipped?: Record<string, number> }>('POST', '/sending/claim', { limit: cfg.claim_limit })
      for (const s of claim.sends ?? []) {
        if (Date.parse(s.claim_expires_at) - Date.now() < 60_000) {continue} // too close to expiry: the next run gets it back as unknown, never twice
        await sendOne(api, cfg, s, counts)
      }
      counts.claimed = (claim.sends ?? []).length
      for (const [k, n] of Object.entries(claim.skipped ?? {})) {counts[`skip_${k}`] = n}
    }
  } catch (err) {
    error = errText(err)
    console.error(`Sender run failed: ${error}`)
  } finally {
    await api.finishRun(run.id, { status: error ? 'error' : 'ok', counts: { mode: 'send', ...counts }, error })
  }
  console.log(`Sent ${counts.sent ?? 0}, rejected ${counts.rejected ?? 0}, retry ${counts.retry ?? 0}, failed ${counts.failed ?? 0}, unknown ${counts.unknown ?? 0}, drafted ${counts.drafted ?? 0}`)
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err)
  process.exitCode = 1
})
