import { promises as dns } from 'node:dns'
import { createServerSupabase } from '@/lib/db'
import { karachiDayStart, karachiToday } from '@/lib/outreach/rules'
import {
  CLAIM_LIMIT_MAX, FIT_PAGES_PER_DAY, GATE_MANUAL_ITEMS, HOSTINGER_DKIM_SELECTORS, SEND_MODE_KEYS, SEND_SETTING, SEND_STREAMS,
  bulkApproveUnlocked, cleanEmailName, creatorFirstLine, emailBrandName, creatorFreshLine, creatorTypes, emailProblems, evaluateDns, firstLine, isSendingMailbox, parseGate, pickMailbox,
  renderBrandFirst, renderBrandFollowUp, renderCreatorFirst, renderCreatorFollowUp, sendCapacity, sendGate, sendWindow,
  type DkimAnswer, type DnsCheck, type EmailNameSource, type GateItem, type GateSetting, type LineSignal, type SendMailboxRow, type SendMode, type SendStream,
} from '@/lib/outreach/sending'

type Supabase = ReturnType<typeof createServerSupabase>

// Server side of sending (pure rules in sending.ts, SQL in
// supabase/outreach_sending_migration.sql). The app drafts, the people
// approve, and the PC runner (agents/sender/) sends only what
// outreach_send_claim() hands it. Every gate stays in SQL.

export interface SendPause { at: string; reason: string; by?: string | null; gate?: unknown }

export interface SendSettings {
  modes: Record<SendStream, SendMode>
  paused: SendPause | null
  gate: GateSetting
  bulkApprove: boolean
  fitCheck: boolean
  bounceResetAt: string | null
}

const asMode = (v: unknown): SendMode => (v === 'approve_each' ? 'approve_each' : 'off')

export async function loadSendSettings(supabase: Supabase): Promise<SendSettings> {
  const keys = [...Object.values(SEND_MODE_KEYS), ...Object.values(SEND_SETTING)]
  const { data, error } = await supabase.from('outreach_settings').select('key, value').in('key', keys)
  if (error) {throw error}
  const m = new Map((data ?? []).map((r) => [r.key as string, r.value as unknown]))
  const paused = m.get(SEND_SETTING.paused)
  return {
    modes: { brand: asMode(m.get(SEND_MODE_KEYS.brand)), creator: asMode(m.get(SEND_MODE_KEYS.creator)) },
    paused: paused && typeof paused === 'object' ? (paused as SendPause) : null,
    gate: parseGate(m.get(SEND_SETTING.gate)),
    bulkApprove: m.get(SEND_SETTING.bulkApprove) === true,
    fitCheck: m.get(SEND_SETTING.fitCheck) === true,
    bounceResetAt: typeof m.get(SEND_SETTING.bounceResetAt) === 'string' ? (m.get(SEND_SETTING.bounceResetAt) as string) : null,
  }
}

export const MAILBOX_SEND_COLUMNS =
  'id, address, is_active, is_personal, webmail_url, send_enabled, send_cap_brands, send_cap_creators, send_warmup_started_on, ' +
  'send_warmup_held_days, send_paused_at, send_pause_reason, send_bounce_reset_at, sender_first_name, sender_title, signature, dns_check, dns_checked_at'

export type SendMailbox = SendMailboxRow & {
  is_personal: boolean
  webmail_url: string | null
  send_pause_reason: string | null
  send_bounce_reset_at: string | null
  dns_checked_at: string | null
}

export async function loadSendMailboxes(supabase: Supabase): Promise<SendMailbox[]> {
  const { data, error } = await supabase.from('outreach_mailboxes').select(MAILBOX_SEND_COLUMNS).order('address')
  if (error) {throw error}
  return (data ?? []) as unknown as SendMailbox[]
}

export function gateFor(settings: SendSettings, mailboxes: SendMailbox[]): { ok: boolean; items: GateItem[] } {
  return sendGate(settings.gate, mailboxes.filter(isSendingMailbox), true)
}

export { GATE_MANUAL_ITEMS }

// ─── DNS ─────────────────────────────────────────────────────────────────────

const DNS_TIMEOUT_MS = 5000
const NO_RECORD = new Set(['ENOTFOUND', 'ENODATA', 'NXDOMAIN', 'ESERVFAIL'])

async function withTimeout<T>(p: Promise<T>): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([p, new Promise<T>((_, rej) => { t = setTimeout(() => rej(Object.assign(new Error('dns timeout'), { code: 'ETIMEOUT' })), DNS_TIMEOUT_MS) })])
  } finally {
    if (t) {clearTimeout(t)}
  }
}

/** A lookup that answers [] for "no such record" and throws for anything else (timeouts, resolver errors). */
async function lookup<T>(fn: () => Promise<T[]>): Promise<T[]> {
  try {
    return await withTimeout(fn())
  } catch (err) {
    if (NO_RECORD.has(String((err as { code?: string }).code))) {return []}
    throw err
  }
}

/** A sending domain's MX, SPF, DKIM (Hostinger selectors) and DMARC records. */
export async function checkSendingDomain(domain: string): Promise<DnsCheck> {
  const d = domain.trim().toLowerCase()
  const [mx, txt, dmarc] = await Promise.all([
    lookup(() => dns.resolveMx(d)),
    lookup(() => dns.resolveTxt(d)),
    lookup(() => dns.resolveTxt(`_dmarc.${d}`)),
  ])
  // Every Hostinger name, current (hostingermail-a/b/c) and old (1/2/3); evaluateDns() judges each.
  const dkim: DkimAnswer[] = await Promise.all(HOSTINGER_DKIM_SELECTORS.map(async (sel) => {
    const name = `${sel}._domainkey.${d}`
    const cname = await lookup(() => dns.resolveCname(name))
    const txt = cname.length ? [] : (await lookup(() => dns.resolveTxt(name))).map((x) => x.join(''))
    return { selector: sel, cname, txt }
  }))
  return evaluateDns(d, {
    mx: mx.map((r) => r.exchange),
    spf: txt.map((x) => x.join('')),
    dmarc: dmarc.map((x) => x.join('')),
    dkim,
  })
}

const MX_CACHE_DAYS = 7

/**
 * Whether a recipient's domain takes mail (an MX record), cached for 7 days
 * in outreach_email_domains. null = the lookup failed (try next run); no
 * SMTP probing, ever.
 */
export async function domainHasMx(supabase: Supabase, domain: string): Promise<boolean | null> {
  const d = domain.trim().toLowerCase()
  const { data } = await supabase.from('outreach_email_domains').select('mx_ok, checked_at').eq('domain', d).maybeSingle()
  if (data && Date.now() - Date.parse(data.checked_at as string) < MX_CACHE_DAYS * 86_400_000) {return data.mx_ok as boolean}
  let hosts: string[]
  try {
    hosts = (await lookup(() => dns.resolveMx(d))).map((r) => r.exchange).filter(Boolean)
  } catch {
    return null
  }
  await supabase.from('outreach_email_domains').upsert({ domain: d, mx_ok: hosts.length > 0, mx_hosts: hosts.slice(0, 10), checked_at: new Date().toISOString() })
  return hosts.length > 0
}

// ─── Planner ─────────────────────────────────────────────────────────────────

interface QueueContact { id: string; first_name: string | null; last_name: string | null; title: string | null; email: string | null; email_norm: string; role_tag: string | null }
interface QueueFit { outcome: string; category: string | null; decision: string | null }
interface QueueItem {
  lead_id: string
  company: string | null
  domain: string | null
  country: string | null
  score: number
  contact: QueueContact | null
  line: LineSignal | null
  fit: QueueFit | null
  waiting: string | null
}
interface DueFollowUp {
  first_send_id: string; brand_lead_id: string; contact_id: string; mailbox_id: string; to_email: string; to_email_norm: string
  to_name: string | null; subject: string; country: string | null; window_zone: string; window_start: number; window_end: number
  company: string | null; first_name: string | null
}
interface CreatorQueueItem {
  lead_id: string; name: string | null; niche: string | null; country: string | null; email: string | null; email_norm: string
  list: string | null; first_name: string | null; noted_video_url: string | null; noted_video_title: string | null
}
interface CreatorDue {
  first_send_id: string; creator_lead_id: string; mailbox_id: string; to_email: string; to_email_norm: string; to_name: string | null
  subject: string; country: string | null; window_zone: string; window_start: number; window_end: number
  name: string | null; niche: string | null; first_name: string | null; open_request: boolean
}

/** Creator follow-ups due (outreach_creator_followup_migration.sql); [] before it. */
export async function creatorFollowUpsDue(supabase: Supabase, limit = 50): Promise<CreatorDue[]> {
  const { data, error } = await supabase.rpc('outreach_send_creator_due', { p_limit: limit })
  if (error) {
    if (error.code === 'PGRST202' || error.code === '42883') {return []}
    throw error
  }
  return (data ?? []) as CreatorDue[]
}

interface DueNext { brand_lead_id: string; company: string | null; country: string | null; mailbox_id: string; contact: QueueContact | null; line: LineSignal | null; fit: QueueFit | null }

export interface PlanResult {
  ran: boolean
  reason: string | null
  capacity: { brand: number; creator: number; total: number }
  pending_first: number
  drafted: number
  skipped: number
  capped: number
  waiting: Record<string, number>
  send_ids: string[]
}

export interface EmailName { name: string; source: EmailNameSource }

/**
 * The company name each brand's emails use (emailBrandName()): a name a
 * person set (extra.email_name), else for Apollo brands the latest name read
 * from the homepage (brand_fit_checks.site_name), else the stored name
 * without batch tags. null = needs a name check. Before
 * outreach_email_name_migration.sql there are no homepage names, so Apollo
 * brands wait until a person sets one.
 */
export async function loadEmailNames(supabase: Supabase, leadIds: string[]): Promise<Map<string, EmailName | null>> {
  const ids = [...new Set(leadIds.filter(Boolean))]
  const out = new Map<string, EmailName | null>()
  for (let i = 0; i < ids.length; i += 200) {
    const part = ids.slice(i, i + 200)
    const [{ data: brands, error: bErr }, { data: sites, error: sErr }] = await Promise.all([
      supabase.from('outreach_brands').select('lead_id, company, list, extra').in('lead_id', part),
      supabase.from('brand_fit_checks').select('lead_id, site_name, created_at').in('lead_id', part)
        .not('site_name', 'is', null).neq('site_name', '').order('created_at', { ascending: false }),
    ])
    if (bErr) {throw bErr}
    if (sErr && sErr.code !== '42703' && sErr.code !== 'PGRST204') {throw sErr}
    const site = new Map<string, string>()
    for (const r of (sErr ? [] : sites ?? [])) {
      if (!site.has(r.lead_id as string)) {site.set(r.lead_id as string, String(r.site_name))}
    }
    for (const b of brands ?? []) {
      const extra = (b.extra && typeof b.extra === 'object' && !Array.isArray(b.extra) ? b.extra : {}) as Record<string, unknown>
      out.set(b.lead_id as string, emailBrandName({
        company: b.company as string | null, list: b.list as string | null,
        override: typeof extra.email_name === 'string' ? extra.email_name : null, siteName: site.get(b.lead_id as string) ?? null,
      }))
    }
  }
  return out
}

/**
 * Sets the name a brand's emails use (extra.email_name), through
 * outreach_edit_lead() so it is logged as an edit. null clears it.
 */
export async function setEmailName(supabase: Supabase, leadId: string, name: string | null, userId: string): Promise<'saved' | 'unchanged' | 'not_found'> {
  const { data: lead, error } = await supabase.from('outreach_brands').select('extra, deleted_at').eq('lead_id', leadId).maybeSingle()
  if (error) {throw error}
  if (!lead || lead.deleted_at) {return 'not_found'}
  const extra = (lead.extra && typeof lead.extra === 'object' && !Array.isArray(lead.extra) ? { ...lead.extra } : {}) as Record<string, unknown>
  const clean = name === null ? null : cleanEmailName(name)
  if ((extra.email_name ?? null) === clean) {return 'unchanged'}
  if (clean) {extra.email_name = clean} else {delete extra.email_name}
  const { error: editErr } = await supabase.rpc('outreach_edit_lead', { p_lead_type: 'brand', p_lead_id: leadId, p_user_id: userId, p_updates: { extra } })
  if (editErr) {throw editErr}
  return 'saved'
}

const fullName = (c: { first_name: string | null; last_name: string | null }) => [c.first_name, c.last_name].filter((x) => x && x.trim()).join(' ').trim() || null
const PLAN_QUEUE_MAX = 100

/**
 * Drafts the next emails as Approvals items (approve each): follow-ups due,
 * a second person at a company after an unanswered follow-up, then new
 * companies by score, as many first emails as today's capacity leaves room
 * for (first-touch items have their own pending cap, outside the 25).
 * Creators (schema 30): first emails only, to Found creators with a video
 * noted at the Check queue, oldest first (outreach_send_creator_queue()).
 * Each stream runs only in approve_each mode, with its own room: today's
 * capacity for the stream less its first emails already waiting.
 */
export async function planSends(supabase: Supabase, userId: string, now: Date = new Date()): Promise<PlanResult> {
  const today = karachiToday(now)
  const settings = await loadSendSettings(supabase)
  const mailboxes = await loadSendMailboxes(supabase)
  const capacity = sendCapacity(mailboxes, today)
  const base: PlanResult = { ran: false, reason: null, capacity, pending_first: 0, drafted: 0, skipped: 0, capped: 0, waiting: {}, send_ids: [] }
  const brandOn = settings.modes.brand === 'approve_each'
  const creatorOn = settings.modes.creator === 'approve_each'
  if (!brandOn && !creatorOn) {return { ...base, reason: 'mode_off' }}
  if (settings.paused) {return { ...base, reason: 'paused' }}
  if (!gateFor(settings, mailboxes).ok) {return { ...base, reason: 'gate' }}
  const live = mailboxes.filter(isSendingMailbox)
  if (live.length === 0) {return { ...base, reason: 'no_mailbox' }}
  const byId = new Map(live.map((m) => [m.id, m]))

  const { data: pendingRows, error: pErr } = await supabase.from('outreach_sends').select('stream')
    .eq('kind', 'first').eq('status', 'pending_approval').limit(1000)
  if (pErr) {throw pErr}
  const pendingFirst = (pendingRows ?? []).length
  const pendingBy = (st: SendStream) => (pendingRows ?? []).filter((r) => r.stream === st).length
  const room = brandOn ? Math.max(0, capacity.brand - pendingBy('brand')) : 0
  const creatorRoom = creatorOn ? Math.max(0, capacity.creator - pendingBy('creator')) : 0

  // What each mailbox already carries per stream: sent / claimed today and every email still to go.
  const dayStart = karachiDayStart(today).toISOString()
  const [{ data: open, error: oErr }, { data: done, error: dErr }] = await Promise.all([
    supabase.from('outreach_sends').select('mailbox_id, stream').in('status', ['pending_approval', 'approved']),
    supabase.from('outreach_sends').select('mailbox_id, stream').in('status', ['claimed', 'sent', 'unknown']).gte('claimed_at', dayStart),
  ])
  if (oErr) {throw oErr}
  if (dErr) {throw dErr}
  const loads: Record<SendStream, Map<string, number>> = { brand: new Map(), creator: new Map() }
  for (const r of [...(open ?? []), ...(done ?? [])]) {
    const m = loads[r.stream === 'creator' ? 'creator' : 'brand']
    m.set(r.mailbox_id as string, (m.get(r.mailbox_id as string) ?? 0) + 1)
  }
  const load = loads.brand

  const waiting: Record<string, number> = {}
  const wait = (k: string) => { waiting[k] = (waiting[k] ?? 0) + 1 }
  const rows: Record<string, unknown>[] = []
  const usedLeads = new Set<string>()

  const mxOk = async (email: string): Promise<boolean> => {
    const ok = await domainHasMx(supabase, email.slice(email.lastIndexOf('@') + 1))
    if (ok === false) {wait('no_mx')}
    if (ok === null) {wait('mx_lookup_failed')}
    return ok === true
  }

  const firstRow = (lead: { lead_id: string; company: string; display: EmailName; country: string | null }, c: QueueContact, line: LineSignal, text: string, fit: QueueFit | null, mb: SendMailbox) => {
    const email = renderBrandFirst({ company: lead.display.name, firstName: c.first_name as string, roleTag: c.role_tag, line: text, creatorTypes: creatorTypes(fit?.category, lead.country), mailbox: mb })
    const problems = emailProblems(email.subject, email.body)
    if (problems.length) {wait('template_problem'); return null}
    const w = sendWindow(lead.country)
    const name = fullName(c)
    return {
      stream: 'brand', brand_lead_id: lead.lead_id, contact_id: c.id, mailbox_id: mb.id, kind: 'first',
      to_email: c.email ?? c.email_norm, to_email_norm: c.email_norm, to_name: name, subject: email.subject, body: email.body,
      template: email.template, line_kind: line.kind, line_signal_id: line.id, line_source_url: line.source_url, line_text: text,
      country: lead.country && /^[A-Z]{2}$/.test(lead.country) ? lead.country : null, window_zone: w.zone, window_start: w.start, window_end: w.end,
      approval: {
        subject: `Email to ${name ?? c.email_norm} at ${lead.display.name}`,
        note: `First email (${email.template}). First line from the ${line.kind} signal: ${line.source_url}. Sent in the ${w.label} window from ${mb.address}.`,
        payload: {
          kind: 'first', stream: 'brand', company: lead.company, display_name: lead.display.name, display_name_source: lead.display.source, to: c.email ?? c.email_norm, to_name: name, title: c.title, role_tag: c.role_tag,
          mailbox_id: mb.id, mailbox_address: mb.address, email_subject: email.subject, template: email.template, window: w.label,
          line: { kind: line.kind, text, source_url: line.source_url, evidence: line.evidence, seen_on: line.seen_on },
        },
      },
    }
  }

  const creatorRow = async (q: CreatorQueueItem): Promise<Record<string, unknown> | null | 'stop'> => {
    const name = (q.name ?? '').trim()
    const niche = (q.niche ?? '').trim()
    const first = (q.first_name ?? '').trim()
    const text = creatorFirstLine(q.noted_video_title, q.noted_video_url)
    if (!text) {wait('no_video'); return null}
    if (!first) {wait('no_first_name'); return null}
    if (!niche) {wait('no_niche'); return null}
    if (!name) {wait('no_name'); return null}
    if (!(await mxOk(q.email_norm))) {return null}
    const mb = pickMailbox(live, 'creator', today, loads.creator) as SendMailbox | null
    if (!mb) {wait('no_mailbox'); return 'stop'}
    const email = renderCreatorFirst({ channelName: name, firstName: first, niche, line: text, mailbox: mb })
    if (emailProblems(email.subject, email.body).length) {
      // Give the mailbox slot back: nothing was drafted on it.
      loads.creator.set(mb.id, Math.max(0, (loads.creator.get(mb.id) ?? 1) - 1))
      wait('template_problem')
      return null
    }
    const w = sendWindow(q.country)
    const url = q.noted_video_url as string
    return {
      stream: 'creator', creator_lead_id: q.lead_id, mailbox_id: mb.id, kind: 'first',
      to_email: q.email ?? q.email_norm, to_email_norm: q.email_norm, to_name: first, subject: email.subject, body: email.body,
      template: email.template, line_kind: 'noted_video', line_source_url: url, line_text: text,
      country: q.country && /^[A-Z]{2}$/.test(q.country) ? q.country : null, window_zone: w.zone, window_start: w.start, window_end: w.end,
      approval: {
        subject: `Email to ${name} (creator, ${q.lead_id})`,
        note: `Creator first email (${email.template}). First line from the video noted at the Check queue: ${url}. Sent in the ${w.label} window from ${mb.address}.`,
        payload: {
          kind: 'first', stream: 'creator', channel: name, niche, to: q.email ?? q.email_norm, to_name: first,
          mailbox_id: mb.id, mailbox_address: mb.address, email_subject: email.subject, template: email.template, window: w.label,
          line: { kind: 'noted_video', text, source_url: url, evidence: q.noted_video_title },
        },
      },
    }
  }

  let due: { follow_ups: DueFollowUp[]; next_contacts: DueNext[] } = { follow_ups: [], next_contacts: [] }
  if (brandOn) {
    const { data: dueData, error: dueErr } = await supabase.rpc('outreach_send_due', { p_limit: 50 })
    if (dueErr) {throw dueErr}
    due = (dueData ?? due) as typeof due
  }

  const names = await loadEmailNames(supabase, [...(due.follow_ups ?? []).map((f) => f.brand_lead_id), ...(due.next_contacts ?? []).map((n) => n.brand_lead_id)])

  // 1. Follow-ups: same mailbox, same thread. Never capped by the first-touch room.
  for (const f of due.follow_ups ?? []) {
    const mb = byId.get(f.mailbox_id)
    if (!mb) {wait('no_mailbox'); continue}
    if (!f.first_name?.trim()) {wait('no_first_name'); continue}
    const display = names.get(f.brand_lead_id)
    if (!display) {wait('needs_name_check'); continue}
    const email = renderBrandFollowUp({ company: display.name, firstName: f.first_name, firstSubject: f.subject, mailbox: mb })
    if (emailProblems(email.subject, email.body).length) {wait('template_problem'); continue}
    usedLeads.add(f.brand_lead_id)
    rows.push({
      stream: 'brand', brand_lead_id: f.brand_lead_id, contact_id: f.contact_id, mailbox_id: mb.id, kind: 'follow_up', first_send_id: f.first_send_id,
      to_email: f.to_email, to_email_norm: f.to_email_norm, to_name: f.to_name, subject: email.subject, body: email.body, template: email.template,
      country: f.country, window_zone: f.window_zone, window_start: f.window_start, window_end: f.window_end,
      approval: {
        subject: `Follow-up to ${f.to_name ?? f.to_email} at ${display.name}`,
        note: `Follow-up 1, same thread, from ${mb.address}. The first email went 4+ working days ago with no reply.`,
        payload: { kind: 'follow_up', stream: 'brand', company: f.company, display_name: display.name, display_name_source: display.source, to: f.to_email, to_name: f.to_name, mailbox_id: mb.id, mailbox_address: mb.address, email_subject: email.subject, template: email.template },
      },
    })
  }

  // 2. The next person at a company we wrote to: same mailbox as the earlier thread.
  let firstLeft = room
  for (const n of due.next_contacts ?? []) {
    if (firstLeft <= 0) {break}
    const c = n.contact
    const mb = byId.get(n.mailbox_id)
    if (!c || !mb) {wait('no_mailbox'); continue}
    if (!c.first_name?.trim()) {wait('no_first_name'); continue}
    const company = (n.company ?? '').trim()
    const display = names.get(n.brand_lead_id)
    if (!display) {wait('needs_name_check'); continue}
    const text = firstLine(display.name, n.line)
    if (!text || !n.line) {wait('no_line'); continue}
    if (!(await mxOk(c.email_norm))) {continue}
    const row = firstRow({ lead_id: n.brand_lead_id, company, display, country: n.country }, c, n.line, text, n.fit, mb)
    if (!row) {continue}
    usedLeads.add(n.brand_lead_id)
    rows.push(row)
    firstLeft -= 1
  }

  // 3. New companies, best score first.
  if (firstLeft > 0) {
    const { data: qData, error: qErr } = await supabase.rpc('outreach_send_queue', { p_limit: Math.min(PLAN_QUEUE_MAX, firstLeft * 3), p_offset: 0, p_ready_only: true })
    if (qErr) {throw qErr}
    const queued = (qData as { items?: QueueItem[] } | null)?.items ?? []
    const queueNames = await loadEmailNames(supabase, queued.map((q) => q.lead_id))
    for (const q of queued) {
      if (firstLeft <= 0) {break}
      if (usedLeads.has(q.lead_id) || !q.contact || !q.line) {continue}
      const c = q.contact
      if (!c.first_name?.trim()) {wait('no_first_name'); continue}
      const company = (q.company ?? '').trim()
      const display = queueNames.get(q.lead_id)
      if (!display) {wait('needs_name_check'); continue}
      const text = firstLine(display.name, q.line)
      if (!text) {wait('no_line'); continue}
      if (!(await mxOk(c.email_norm))) {continue}
      const mb = pickMailbox(live, 'brand', today, load) as SendMailbox | null
      if (!mb) {wait('no_mailbox'); break}
      const row = firstRow({ lead_id: q.lead_id, company, display, country: q.country }, c, q.line, text, q.fit, mb)
      if (!row) {continue}
      usedLeads.add(q.lead_id)
      rows.push(row)
      firstLeft -= 1
    }
  }

  // 4. Creator follow-up 1 (template C2): once, 4 business days after the
  // first email, same mailbox and thread. Never capped by the first-touch room.
  if (creatorOn) {
    for (const f of await creatorFollowUpsDue(supabase)) {
      const mb = byId.get(f.mailbox_id)
      if (!mb) {wait('no_mailbox'); continue}
      const first = (f.first_name ?? f.to_name ?? '').trim()
      if (!first) {wait('no_first_name'); continue}
      const fresh = creatorFreshLine(f.niche, f.open_request)
      const email = renderCreatorFollowUp({ firstName: first, firstSubject: f.subject, freshLine: fresh, mailbox: mb })
      if (emailProblems(email.subject, email.body).length) {wait('template_problem'); continue}
      rows.push({
        stream: 'creator', creator_lead_id: f.creator_lead_id, mailbox_id: mb.id, kind: 'follow_up', first_send_id: f.first_send_id,
        to_email: f.to_email, to_email_norm: f.to_email_norm, to_name: f.to_name, subject: email.subject, body: email.body, template: email.template,
        line_kind: f.open_request ? 'open_request' : 'shortlists', line_text: fresh,
        country: f.country, window_zone: f.window_zone, window_start: f.window_start, window_end: f.window_end,
        approval: {
          subject: `Creator follow-up to ${f.name ?? f.to_email} (${f.creator_lead_id})`,
          note: `Creator follow-up 1, same thread, from ${mb.address}. The first email went 4+ working days ago with no reply. Fresh line: ${f.open_request ? 'an open creator request in their niche' : 'the shortlists line'}.`,
          payload: {
            kind: 'follow_up', stream: 'creator', channel: f.name, niche: f.niche, to: f.to_email, to_name: f.to_name,
            mailbox_id: mb.id, mailbox_address: mb.address, email_subject: email.subject, template: email.template,
          },
        },
      })
    }
  }

  // 5. Creators (schema 30): first emails, oldest Found creator first.
  let creatorLeft = creatorRoom
  if (creatorLeft > 0) {
    const { data: cData, error: cErr } = await supabase.rpc('outreach_send_creator_queue', { p_limit: Math.min(PLAN_QUEUE_MAX, creatorLeft * 3) })
    // Before the discovery migration the function is missing: no creator emails.
    if (cErr && cErr.code !== 'PGRST202' && cErr.code !== '42883') {throw cErr}
    for (const q of ((cData as { items?: CreatorQueueItem[] } | null)?.items ?? [])) {
      if (creatorLeft <= 0) {break}
      const row = await creatorRow(q)
      if (row === 'stop') {break}
      if (!row) {continue}
      rows.push(row)
      creatorLeft -= 1
    }
  }

  if (rows.length === 0) {return { ...base, ran: true, pending_first: pendingFirst, waiting }}
  const { data, error } = await supabase.rpc('outreach_send_draft', { p_rows: rows, p_first_cap: capacity.total, p_user_id: userId })
  if (error) {throw error}
  const out = data as { added: number; skipped: number; capped: number; pending_first: number; send_ids: string[] }
  return { ...base, ran: true, pending_first: out.pending_first, drafted: out.added, skipped: out.skipped, capped: out.capped, waiting, send_ids: out.send_ids }
}

// ─── Status (the Sending page, the runner, Cuto) ─────────────────────────────

export interface SendStatus {
  modes: Record<SendStream, SendMode>
  paused: SendPause | null
  gate: { ok: boolean; items: GateItem[] }
  capacity: { brand: number; creator: number; total: number }
  counts: { pending_approval: number; approved: number; claimed: number; unknown: number; sent_today: number; failed_today: number; cancelled_today: number }
  bounces: { sends: number; bounces: number; complaints: number; tripped: boolean }
  mailboxes: { id: string; address: string; sending: boolean; paused: boolean; pause_reason: string | null; cap_brands_today: number; cap_creators_today: number; sent_today: number }[]
  bulk_approve: { on: boolean; unlocked: boolean; reason: string | null }
  fit_check: { on: boolean; today: number; max: number }
  runner: { last_run_at: string | null; last_status: string | null; last_finished_at: string | null }
  claim_limit_max: number
}

async function counted(p: PromiseLike<{ count: number | null; error: unknown }>): Promise<number> {
  const { count, error } = await p
  if (error) {throw error}
  return count ?? 0
}

export async function sendingStatus(supabase: Supabase, now: Date = new Date()): Promise<SendStatus> {
  const today = karachiToday(now)
  const dayStart = karachiDayStart(today).toISOString()
  const [settings, mailboxes] = await Promise.all([loadSendSettings(supabase), loadSendMailboxes(supabase)])
  const head = () => supabase.from('outreach_sends').select('id', { count: 'exact', head: true })
  const [pending, approved, claimed, unknown, sentToday, failedToday, cancelledToday] = await Promise.all([
    counted(head().eq('status', 'pending_approval')),
    counted(head().eq('status', 'approved')),
    counted(head().eq('status', 'claimed')),
    counted(head().eq('status', 'unknown')),
    counted(head().eq('status', 'sent').gte('sent_at', dayStart)),
    counted(head().eq('status', 'failed').gte('updated_at', dayStart)),
    counted(head().eq('status', 'cancelled').gte('updated_at', dayStart)),
  ])
  const { data: gate, error: gErr } = await supabase.rpc('outreach_send_bounce_gate', { p_mailbox_id: null })
  if (gErr) {throw gErr}
  const { data: sentRows, error: sErr } = await supabase.from('outreach_sends').select('mailbox_id').eq('status', 'sent').gte('sent_at', dayStart)
  if (sErr) {throw sErr}
  const sentBy = new Map<string, number>()
  for (const r of sentRows ?? []) {sentBy.set(r.mailbox_id as string, (sentBy.get(r.mailbox_id as string) ?? 0) + 1)}

  const { data: first } = await supabase.from('outreach_sends').select('sent_at').eq('status', 'sent').order('sent_at', { ascending: true }).limit(1).maybeSingle()
  const firstSentOn = first?.sent_at ? karachiToday(new Date(first.sent_at as string)) : null
  const stops = [settings.paused?.at, ...mailboxes.map((m) => m.send_paused_at)].filter((x): x is string => Boolean(x)).sort()
  const { data: lastComplaint } = await supabase.from('outreach_sends').select('complaint_at').not('complaint_at', 'is', null).order('complaint_at', { ascending: false }).limit(1).maybeSingle()
  const lastStop = [stops[stops.length - 1], lastComplaint?.complaint_at as string | undefined, settings.bounceResetAt ?? undefined].filter((x): x is string => Boolean(x)).sort().pop()
  const unlocked = bulkApproveUnlocked(firstSentOn, lastStop ? karachiToday(new Date(lastStop)) : null, today)

  const { count: fitToday } = await supabase.from('brand_fit_checks').select('id', { count: 'exact', head: true }).eq('checked_on', today)
  const { data: run } = await supabase.from('agent_runs').select('started_at, finished_at, status').eq('agent', 'sender').order('started_at', { ascending: false }).limit(1).maybeSingle()

  return {
    modes: settings.modes,
    paused: settings.paused,
    gate: gateFor(settings, mailboxes),
    capacity: sendCapacity(mailboxes, today),
    counts: { pending_approval: pending, approved, claimed, unknown, sent_today: sentToday, failed_today: failedToday, cancelled_today: cancelledToday },
    bounces: gate as SendStatus['bounces'],
    mailboxes: mailboxes.filter((m) => m.send_enabled || m.send_paused_at).map((m) => ({
      id: m.id, address: m.address, sending: isSendingMailbox(m), paused: Boolean(m.send_paused_at), pause_reason: m.send_pause_reason,
      cap_brands_today: sendCapacity([{ ...m, send_paused_at: null, send_enabled: true }], today).brand,
      cap_creators_today: sendCapacity([{ ...m, send_paused_at: null, send_enabled: true }], today).creator,
      sent_today: sentBy.get(m.id) ?? 0,
    })),
    bulk_approve: { on: settings.bulkApprove && unlocked.ok, unlocked: unlocked.ok, reason: unlocked.reason },
    fit_check: { on: settings.fitCheck, today: fitToday ?? 0, max: FIT_PAGES_PER_DAY },
    runner: { last_run_at: (run?.started_at as string | undefined) ?? null, last_status: (run?.status as string | undefined) ?? null, last_finished_at: (run?.finished_at as string | undefined) ?? null },
    claim_limit_max: CLAIM_LIMIT_MAX,
  }
}

export const STREAMS = SEND_STREAMS
