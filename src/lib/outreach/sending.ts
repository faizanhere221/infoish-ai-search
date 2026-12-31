// Pure rules for email sending in approve-each mode (schema 29,
// supabase/outreach_sending_migration.sql). Erasable TS, relative imports
// only: scripts/outreach-check.mjs imports this file with Node's type
// stripping, and agents/sender imports it.
//
// The app decides everything: what to draft, in which words, from which
// mailbox and when. The sender on Faizan's PC only sends what
// outreach_send_claim() hands it. First lines are fixed templates filled from
// one stored signal (its source URL shows on the Approvals card); a model
// never writes a claim. No signal, no send.
//
// Mirrored in SQL (change both): sendWindow() / sendWindowOk() and
// outreach_send_window_ok(), businessDaysBetween() / addBusinessDays() and
// outreach_business_days_between() / outreach_add_business_days(),
// mailboxSendCap() and outreach_send_mailbox_cap(), bounceGate() and
// outreach_send_bounce_gate(), creatorEmailProblem() and the creator branch
// of outreach_send_blocker().

import { LEGAL_COMPANY_NAME, LEGAL_REGISTERED_OFFICE } from '../../config/legal.ts'
import { isPersonalEmailDomain } from './brand-signals.ts'
import { bannedFound, HYPE_WORDS } from '../seo/values.ts'

export const SEND_STREAMS = ['brand', 'creator'] as const
export type SendStream = (typeof SEND_STREAMS)[number]
// 'auto' is not built: every email waits for a person (approve each).
export const SEND_MODES = ['off', 'approve_each'] as const
export type SendMode = (typeof SEND_MODES)[number]
export const SEND_MODE_KEYS: Record<SendStream, string> = { brand: 'send_mode_brands', creator: 'send_mode_creators' }
export const SEND_STATUSES = ['pending_approval', 'approved', 'claimed', 'sent', 'failed', 'unknown', 'cancelled'] as const
export type SendStatus = (typeof SEND_STATUSES)[number]
export const SEND_STATUS_LABELS: Record<SendStatus, string> = {
  pending_approval: 'Waiting for approval', approved: 'Approved, waiting for its window', claimed: 'Sending',
  sent: 'Sent', failed: 'Failed', unknown: 'Unknown (check the Sent folder)', cancelled: 'Cancelled',
}

// Per mailbox per day: ceiling 10 brands + 5 creators, start at 5 + 3 (Faizan).
export const SEND_CAP_MAX = { brand: 10, creator: 5 } as const
export const SEND_CAP_DEFAULT = { brand: 5, creator: 3 } as const
// Warm-up of a new mailbox from its first agent send: week 1, 2, 3, then +1 a week.
export const WARMUP_STEPS = { brand: [2, 3, 5], creator: [1, 2, 3] } as const
export const FOLLOW_UP_BUSINESS_DAYS = 4
export const NEXT_CONTACT_DAYS = 7
export const MAX_CONTACTS_PER_30_DAYS = 2
export const BOUNCE_GATE = { window: 50, minBounces: 3, maxPct: 5 } as const
export const CLEAN_WEEKS_DAYS = 14 // "Approve all of today's" unlocks after 2 clean weeks
export const CLAIM_LIMIT_MAX = 10
export const FIT_PAGES_PER_DAY = 40

// Settings keys (outreach_settings; a new key needs no migration).
export const SEND_SETTING = {
  paused: 'send_paused', // {at, reason, gate?, by?}: no claim while set
  bounceResetAt: 'send_bounce_reset_at',
  gate: 'send_gate', // the checklist before the first send
  bulkApprove: 'send_bulk_approve',
  fitCheck: 'fit_check_enabled',
} as const

// ─── Send windows ────────────────────────────────────────────────────────────

const EU_ZONES: Record<string, string> = {
  GB: 'Europe/London', IE: 'Europe/Dublin', DE: 'Europe/Berlin', NL: 'Europe/Amsterdam', FR: 'Europe/Paris', ES: 'Europe/Madrid',
  IT: 'Europe/Rome', BE: 'Europe/Brussels', AT: 'Europe/Vienna', SE: 'Europe/Stockholm', DK: 'Europe/Copenhagen', FI: 'Europe/Helsinki',
  PL: 'Europe/Warsaw', PT: 'Europe/Lisbon', CZ: 'Europe/Prague', CH: 'Europe/Zurich', NO: 'Europe/Oslo', GR: 'Europe/Athens',
  RO: 'Europe/Bucharest', HU: 'Europe/Budapest', EE: 'Europe/Tallinn', LV: 'Europe/Riga', LT: 'Europe/Vilnius', LU: 'Europe/Luxembourg',
  SK: 'Europe/Bratislava', SI: 'Europe/Ljubljana', HR: 'Europe/Zagreb', BG: 'Europe/Sofia', CY: 'Asia/Nicosia', MT: 'Europe/Malta',
}

export interface SendWindow { zone: string; start: number; end: number; label: string }

/** US / Canada 10:00 to 14:00 Eastern (Faizan's evening), UK / EU 09:00 to 17:00 local, else 13:00 to 17:00 UTC. Mon to Fri. */
export function sendWindow(country: string | null | undefined): SendWindow {
  const c = String(country ?? '').trim().toUpperCase()
  if (c === 'US' || c === 'CA') {return { zone: 'America/New_York', start: 10, end: 14, label: '10:00 to 14:00 Eastern' }}
  if (EU_ZONES[c]) {return { zone: EU_ZONES[c], start: 9, end: 17, label: `09:00 to 17:00 ${EU_ZONES[c].split('/')[1].replace(/_/g, ' ')} time` }}
  return { zone: 'UTC', start: 13, end: 17, label: '13:00 to 17:00 UTC' }
}

function zoned(at: Date, zone: string): { weekday: number; hour: number } {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: zone, weekday: 'short', hour: '2-digit', hourCycle: 'h23' }).formatToParts(at)
  const wd = parts.find((p) => p.type === 'weekday')?.value ?? 'Mon'
  const hour = Number(parts.find((p) => p.type === 'hour')?.value ?? 0)
  return { weekday: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(wd) + 1, hour }
}

/** Mirrors outreach_send_window_ok(): Mon to Fri, start <= hour < end, in the zone. */
export function sendWindowOk(w: Pick<SendWindow, 'zone' | 'start' | 'end'>, at: Date): boolean {
  const z = zoned(at, w.zone)
  return z.weekday < 6 && z.hour >= w.start && z.hour < w.end
}

// ─── Working days (Karachi dates, YYYY-MM-DD) ────────────────────────────────

const day = (s: string) => new Date(`${s}T00:00:00Z`)
const iso = (d: Date) => d.toISOString().slice(0, 10)

export function businessDaysBetween(from: string, to: string): number {
  if (to <= from) {return 0}
  let n = 0
  const d = day(from)
  const end = day(to)
  for (d.setUTCDate(d.getUTCDate() + 1); d <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) {n++}
  }
  return n
}

export function addBusinessDays(from: string, n: number): string {
  const d = day(from)
  let added = 0
  while (added < n) {
    d.setUTCDate(d.getUTCDate() + 1)
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) {added++}
  }
  return iso(d)
}

// ─── Mailbox caps and the bounce gate ────────────────────────────────────────

/** Today's cap for a stream on one mailbox after warm-up. Mirrors outreach_send_mailbox_cap(). */
export function mailboxSendCap(startedOn: string | null, heldDays: number, cap: number, stream: SendStream, today: string): number {
  const week = startedOn ? Math.max(0, Math.floor((Math.round((day(today).getTime() - day(startedOn).getTime()) / 86_400_000) - (heldDays || 0)) / 7)) : 0
  const steps = WARMUP_STEPS[stream]
  const warm = week < steps.length ? steps[week] : steps[steps.length - 1] + (week - (steps.length - 1))
  return Math.min(Math.max(cap, 0), warm)
}

/** The week of warm-up a mailbox is in (1 = its first week), for the screens. */
export function warmupWeek(startedOn: string | null, heldDays: number, today: string): number {
  if (!startedOn) {return 1}
  return Math.max(0, Math.floor((Math.round((day(today).getTime() - day(startedOn).getTime()) / 86_400_000) - (heldDays || 0)) / 7)) + 1
}

export interface GateSend { bounced: boolean; complaint: boolean }

/** >= 3 bounces AND more than 5% of the last 50 sends, or any spam complaint. Mirrors outreach_send_bounce_gate(). */
export function bounceGate(lastSends: GateSend[]): { sends: number; bounces: number; complaints: number; tripped: boolean } {
  const s = lastSends.slice(0, BOUNCE_GATE.window)
  const bounces = s.filter((x) => x.bounced).length
  const complaints = s.filter((x) => x.complaint).length
  return { sends: s.length, bounces, complaints, tripped: complaints > 0 || (bounces >= BOUNCE_GATE.minBounces && bounces * 100 > s.length * BOUNCE_GATE.maxPct) }
}

/** "Approve all of today's" unlocks after 14 days of sending with no pause or complaint in them. */
export function bulkApproveUnlocked(firstSentOn: string | null, lastStopOn: string | null, today: string): { ok: boolean; reason: string | null } {
  if (!firstSentOn) {return { ok: false, reason: 'Nothing sent yet.' }}
  const since = lastStopOn && lastStopOn > firstSentOn ? lastStopOn : firstSentOn
  const days = Math.round((day(today).getTime() - day(since).getTime()) / 86_400_000)
  return days >= CLEAN_WEEKS_DAYS ? { ok: true, reason: null } : { ok: false, reason: `${CLEAN_WEEKS_DAYS - days} more clean day${CLEAN_WEEKS_DAYS - days === 1 ? '' : 's'} needed.` }
}

// ─── Which mailboxes may send ────────────────────────────────────────────────

// Never from the product domain or a shared / alerts address.
export const SEND_BLOCKED_DOMAINS = ['infoishai.com']
export const SEND_BLOCKED_LOCALS = ['hello', 'alerts', 'alert', 'support', 'info', 'noreply', 'no-reply', 'admin', 'billing', 'team']

export function mailboxSendProblem(address: string): string | null {
  const [local, domain] = address.trim().toLowerCase().split('@')
  if (!local || !domain) {return 'Not an email address.'}
  if (SEND_BLOCKED_DOMAINS.includes(domain)) {return `Never send outreach from ${domain}: use a separate sending domain.`}
  if (SEND_BLOCKED_LOCALS.includes(local)) {return `${local}@ is a shared address and never sends outreach.`}
  return null
}

export interface DnsRecords {
  mx: string[]
  spf: string[] // TXT records starting v=spf1
  dmarc: string[] // TXT at _dmarc
  dkim: DkimAnswer[] // what each Hostinger DKIM name answers
}

/** One DKIM name's answers: its CNAME targets and TXT records. */
export interface DkimAnswer { selector: string; cname: string[]; txt: string[] }

export interface DnsCheck { domain: string; ok: boolean; mx: boolean; spf: boolean; dkim: boolean; dmarc: boolean; problems: string[] }

// Hostinger mail: MX at mx1/mx2.hostinger.com, SPF include _spf.mail.hostinger.com,
// DKIM CNAMEs hostingermail-a/-b/-c._domainkey -> hostingermail-{a,b,c}.dkim.mail.hostinger.com
// (Hostinger's current names; the older hostingermail1/2/3 still pass).
// docs/sending-domains.md has the setup.
export const HOSTINGER_DKIM_CURRENT = ['hostingermail-a', 'hostingermail-b', 'hostingermail-c']
export const HOSTINGER_DKIM_OLD = ['hostingermail1', 'hostingermail2', 'hostingermail3']
export const HOSTINGER_DKIM_SELECTORS = [...HOSTINGER_DKIM_CURRENT, ...HOSTINGER_DKIM_OLD]

const bareHost = (h: string) => h.trim().toLowerCase().replace(/\.$/, '')

/**
 * DKIM passes when one current name is a CNAME to its own Hostinger target
 * (hostingermail-a._domainkey -> hostingermail-a.dkim.mail.hostinger.com),
 * or one old name (hostingermail1/2/3) answers a CNAME or a DKIM key.
 */
export function dkimPasses(answers: DkimAnswer[]): boolean {
  return answers.some((a) => {
    const sel = a.selector.trim().toLowerCase()
    if ((HOSTINGER_DKIM_CURRENT as string[]).includes(sel)) {
      return a.cname.some((c) => bareHost(c) === `${sel}.dkim.mail.hostinger.com`)
    }
    if ((HOSTINGER_DKIM_OLD as string[]).includes(sel)) {
      return a.cname.some((c) => bareHost(c).length > 0) || a.txt.some((t) => /\bp=[A-Za-z0-9+/]/.test(t))
    }
    return false
  })
}
export const HOSTINGER_SPF_INCLUDE = 'include:_spf.mail.hostinger.com'

export function evaluateDns(domain: string, r: DnsRecords): DnsCheck {
  const problems: string[] = []
  const mx = r.mx.length > 0
  if (!mx) {problems.push('No MX record: mail to this domain has nowhere to go.')}
  const spfRecords = r.spf.filter((t) => /^v=spf1\b/i.test(t.trim()))
  const spf = spfRecords.length === 1 && /include:_spf\.mail\.hostinger\.com/i.test(spfRecords[0])
  if (spfRecords.length === 0) {problems.push(`No SPF record (TXT "v=spf1 ${HOSTINGER_SPF_INCLUDE} ~all").`)}
  else if (spfRecords.length > 1) {problems.push('More than one SPF record: keep one.')}
  else if (!spf) {problems.push(`The SPF record does not include Hostinger (${HOSTINGER_SPF_INCLUDE}).`)}
  const dkim = dkimPasses(r.dkim)
  if (!dkim) {problems.push('No DKIM record (Hostinger CNAME hostingermail-a._domainkey -> hostingermail-a.dkim.mail.hostinger.com, and -b, -c).')}
  const dmarc = r.dmarc.some((t) => /^v=DMARC1\b/i.test(t.trim()))
  if (!dmarc) {problems.push('No DMARC record (TXT at _dmarc, "v=DMARC1; p=none; ...").')}
  return { domain, ok: problems.length === 0, mx, spf, dkim, dmarc, problems }
}

// ─── The email ───────────────────────────────────────────────────────────────

export const STOP_LINE = "Not interested? Reply STOP and we won't email you again."
// One version for every creator email (Faizan, step 3 decisions).
export const CREATOR_FEE_LINE = "Free to join. On paid managed deals we bring you, Infoishai's fee is 10% of the creator fee."
export const COMPANY_LINE = `${LEGAL_COMPANY_NAME}, ${LEGAL_REGISTERED_OFFICE}`

export interface SendingMailbox {
  id: string
  address: string
  sender_first_name: string | null
  sender_title: string | null
  signature: string | null
}

/** What a mailbox lacks before it can send: the sender's name and title and the signature line. */
export function mailboxIdentityMissing(m: SendingMailbox): string[] {
  const out: string[] = []
  if (!m.sender_first_name?.trim()) {out.push('sender first name')}
  if (!m.sender_title?.trim()) {out.push('sender title')}
  if (!m.signature?.trim()) {out.push('signature line')}
  return out
}

export const SIGNATURE_MAX_LINES = 3
export const SIGNATURE_LINE_MAX = 80

/** The signature's lines as typed: line breaks kept, each line trimmed, empty lines dropped. */
export function signatureLines(signature: string | null | undefined): string[] {
  return String(signature ?? '').replace(/\r\n?/g, '\n').split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean)
}

/**
 * A signature as saved from the Sending page: plain text, 1 to 3 lines of at
 * most 80 characters ("Faizan Islam" / "Founder, Infoishai"). Answers the
 * cleaned text (lines joined by \n) or the problem.
 */
export function cleanSignature(v: string | null | undefined): { value: string | null; error: string | null } {
  const lines = signatureLines(v)
  if (lines.length === 0) {return { value: null, error: null }}
  if (lines.length > SIGNATURE_MAX_LINES) {return { value: null, error: `At most ${SIGNATURE_MAX_LINES} lines.` }}
  if (lines.some((l) => l.length > SIGNATURE_LINE_MAX)) {return { value: null, error: `At most ${SIGNATURE_LINE_MAX} characters a line.` }}
  if (lines.some((l) => /[<>]|https?:\/\//i.test(l))) {return { value: null, error: 'Plain text only: no links or HTML.' }}
  const value = lines.join('\n')
  if (value.length > 200) {return { value: null, error: 'At most 200 characters in all.' }}
  return { value, error: null }
}

/** Best, then the signature on its own lines, then the company line. */
export function signatureBlock(m: SendingMailbox): string {
  return ['Best,', ...signatureLines(m.signature), COMPANY_LINE].join('\n')
}

/** How every cold email ends: Best, the signature, the company line, then the STOP line last. */
export function closingBlock(m: SendingMailbox): string {
  return `${signatureBlock(m)}\n${STOP_LINE}`
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
const monthYear = (d: string | null | undefined) => {
  const m = /^(\d{4})-(\d{2})/.exec(String(d ?? ''))
  return m ? `${MONTHS[Number(m[2]) - 1]} ${m[1]}` : null
}
const PLATFORM_NAMES: Record<string, string> = { youtube: 'YouTube', linkedin: 'LinkedIn', twitter: 'X', x: 'X', tiktok: 'TikTok', instagram: 'Instagram' }

/** A brand's own words for the first line: no dashes, one line, quotes out, at most 160 characters at a word. */
export function cleanQuote(text: string): string {
  let t = text.replace(/\s*[\u2013\u2014]\s*|\s+-{1,2}\s+/g, ', ').replace(/["\u201C\u201D]/g, '').replace(/\s+/g, ' ').trim()
  t = t.replace(/\s*,\s*,/g, ',').replace(/^[,\s]+|[,\s]+$/g, '')
  if (t.length > 160) {t = t.slice(0, 160).replace(/\s+\S*$/, '').replace(/[,;:]$/, '')}
  return t
}

// ─── The company name in an email ────────────────────────────────────────────

/** Most characters a company name in an email takes. */
export const EMAIL_NAME_MAX = 80

const BATCH = String.raw`(?:[WSFXP]\s?\d{2}|(?:Winter|Summer|Spring|Fall|Autumn)\s+(?:20)?\d{2})`
const YC = String.raw`(?:YC|Y\s*Combinator)`
// "(YC X25)", "(Y Combinator P25)", "(W24)", "[YC]", "(Winter 2024)", "(YC, S21)".
const BATCH_TAG = new RegExp(String.raw`\s*[([]\s*(?:${YC}(?:\s*[,:]?\s*${BATCH})?|${BATCH})\s*[)\]]`, 'gi')
// A bare tag at the end: "Acme YC W24", "Acme - YC S21", "Acme | Y Combinator".
const TRAILING_TAG = new RegExp(String.raw`(?:\s*[-|,\u00B7:]\s*|\s+)${YC}(?:\s+${BATCH})?\s*$`, 'i')

/**
 * The stored company name without batch tags, as it goes in a subject and
 * body: "Acme (YC X25)" -> "Acme". Other brackets ("(test)") stay.
 */
export function stripBatchTags(company: string | null | undefined): string {
  let t = String(company ?? '').replace(BATCH_TAG, ' ')
  for (let i = 0; i < 2; i += 1) {t = t.replace(TRAILING_TAG, '')}
  return t.replace(/\s+/g, ' ').replace(/^[\s,|:-]+|[\s,|:-]+$/g, '').trim()
}

/** A name a person typed for emails: plain text, one line, no links or dashes. null = not usable. */
export function cleanEmailName(v: unknown): string | null {
  if (typeof v !== 'string') {return null}
  const t = stripBatchTags(v.replace(/[\r\n\t]+/g, ' ').replace(/["<>]/g, ''))
  if (!t || t.length > EMAIL_NAME_MAX) {return null}
  if (/https?:\/\/|www\./i.test(t) || /[\u2013\u2014]/.test(t)) {return null}
  return t
}

const GENERIC_SITE_WORDS = new Set(['home', 'homepage', 'home page', 'welcome', 'index', 'official site', 'official website', 'website', 'landing', 'untitled', 'login', 'sign in', 'just a moment...', 'just a moment', 'access denied', '404', 'not found', 'page not found', 'coming soon'])
const alnum = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')

/** The domain's own label: "app.acme-ai.com" -> "acmeai". */
function domainStem(domain: string | null | undefined): string {
  const host = String(domain ?? '').toLowerCase().replace(/^https?:\/\//, '').split('/')[0].replace(/^www\./, '')
  const parts = host.split('.').filter(Boolean)
  if (parts.length === 0) {return ''}
  // Skip a two-part public suffix (co.uk, com.au) and an app./get./try. prefix.
  const tld2 = parts.length >= 3 && /^(co|com|org|net|ac|gov)$/.test(parts[parts.length - 2]) ? 3 : 2
  const label = parts[Math.max(0, parts.length - tld2)] ?? ''
  return alnum(label.replace(/^(get|try|use|join|go)(?=[a-z]{3,})/, ''))
}

/**
 * The brand's own name from its homepage, read during the fit check:
 * og:site_name when it reads as a name, else the part of the <title> that
 * matches the domain ("Acme | AI agents for sales" on acme.ai -> "Acme").
 * Never a guess: no match = null, and the email waits for a person.
 */
export function siteNameFrom(f: { og_site_name?: string | null; title?: string | null }, domain: string | null | undefined): string | null {
  const ok = (s: string | null | undefined): string | null => {
    const t = cleanEmailName(String(s ?? '').replace(/\s+/g, ' ').trim())
    if (!t || t.length > 60 || GENERIC_SITE_WORDS.has(t.toLowerCase())) {return null}
    return t
  }
  const stem = domainStem(domain)
  const matches = (s: string) => {
    const a = alnum(s)
    return Boolean(stem && a && (a === stem || (a.length >= 3 && (stem.includes(a) || a.includes(stem)))))
  }
  const og = ok(f.og_site_name)
  if (og && (!stem || matches(og) || og.split(/\s+/).length <= 3)) {return og}
  const parts = String(f.title ?? '').split(/\s*[|\u00B7]\s*|\s+[\u2013\u2014-]\s+|:\s+/).map((p) => p.trim()).filter(Boolean)
  for (const p of parts) {
    const t = ok(p)
    if (t && matches(t)) {return t}
  }
  return null
}

export type EmailNameSource = 'person' | 'homepage' | 'company'
export interface EmailNameInput {
  company: string | null | undefined
  list: string | null | undefined
  /** extra.email_name: typed by a person on the Sending page or the Approvals card. */
  override?: string | null
  /** brand_fit_checks.site_name: the latest one read from the homepage. */
  siteName?: string | null
}

/**
 * The company name an email uses. A name a person set wins. Apollo brands
 * (their company names are built from the domain) need the homepage's own
 * name; without one the email waits as needs_name_check. Every other list
 * uses the stored name without batch tags.
 */
export function emailBrandName(i: EmailNameInput): { name: string; source: EmailNameSource } | null {
  const typed = cleanEmailName(i.override)
  if (typed) {return { name: typed, source: 'person' }}
  if (i.list === 'apollo') {
    const site = cleanEmailName(i.siteName)
    return site ? { name: site, source: 'homepage' } : null
  }
  const name = cleanEmailName(i.company)
  return name ? { name, source: 'company' } : null
}

/**
 * Swaps the company name everywhere it appears in a subject or body (the
 * Approvals card edit). Whole words only, so "Acme" in "Acmes" stays.
 */
export function replaceCompanyName(text: string, from: string, to: string): string {
  const f = from.trim()
  if (!f || f === to) {return text}
  const esc = f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return text.replace(new RegExp(`(^|[^A-Za-z0-9])${esc}(?=$|[^A-Za-z0-9])`, 'g'), (_m, pre: string) => `${pre}${to}`)
}

export interface LineSignal {
  id: string
  kind: string
  source_url: string
  evidence: string
  detail: Record<string, unknown> | null
  seen_on: string
  event_on: string | null
  platform?: string | null
  sighting_seen_on?: string | null
}

/**
 * The first line, from one stored signal only (no model). null = no line,
 * so no send. competitor_of is never a line: the brand we work with stays
 * internal.
 */
export function firstLine(company: string, s: LineSignal | null): string | null {
  if (!s) {return null}
  const name = company.trim()
  const detail = s.detail ?? {}
  const str = (k: string) => (typeof detail[k] === 'string' ? cleanQuote(detail[k] as string).slice(0, 60) : '')
  switch (s.kind) {
    case 'sponsors_creators': {
      const platform = PLATFORM_NAMES[String(s.platform ?? '').toLowerCase()]
      const when = monthYear(s.sighting_seen_on ?? s.seen_on)
      return `I saw ${name} sponsor a creator${platform ? ` on ${platform}` : ''}${when ? ` in ${when}` : ''}.`
    }
    case 'funding': {
      const round = str('round')
      const when = monthYear(s.event_on ?? s.seen_on)
      return round ? `Congrats on the ${round} for ${name}${when ? ` (${when})` : ''}.` : `Congrats on the ${name} funding news${when ? ` from ${when}` : ''}.`
    }
    case 'launch': {
      const product = str('product')
      const when = monthYear(s.event_on ?? s.seen_on)
      return product ? `Congrats on launching ${product}${when ? ` in ${when}` : ''}.` : `Congrats on the ${name} launch${when ? ` in ${when}` : ''}.`
    }
    case 'ai_saas_fit': {
      const q = cleanQuote(s.evidence)
      if (!q) {return null}
      return `I came across ${name}: "${q}${/[.!?]$/.test(q) ? '' : '.'}"`
    }
    case 'yc': {
      const batch = str('batch')
      return batch ? `I saw ${name} is in Y Combinator's ${batch} batch.` : `I saw ${name} in the Y Combinator directory.`
    }
    default:
      return null
  }
}

export const FIT_CATEGORIES = ['ai', 'saas', 'devtool', 'security', 'data', 'productivity', 'other_tech', 'not_tech', 'unclear'] as const
export type FitCategory = (typeof FIT_CATEGORIES)[number]
export const FIT_CATEGORY_LABELS: Record<FitCategory, string> = {
  ai: 'AI', saas: 'SaaS', devtool: 'Developer tools', security: 'Security', data: 'Data', productivity: 'Productivity',
  other_tech: 'Other tech', not_tech: 'Not tech', unclear: 'Not clear',
}
/** Categories that count as a fit (a fit check adds the ai_saas_fit signal). */
export const FIT_OK: readonly FitCategory[] = ['ai', 'saas', 'devtool', 'security', 'data', 'productivity', 'other_tech']

const CREATOR_TYPES: Partial<Record<FitCategory, string>> = {
  ai: 'AI and tech creators on YouTube, X and LinkedIn',
  devtool: 'developer and coding creators on YouTube and X',
  security: 'cybersecurity and tech creators on YouTube and LinkedIn',
  data: 'data and AI creators on YouTube and LinkedIn',
  saas: 'SaaS and productivity creators on YouTube and LinkedIn',
  productivity: 'productivity and tech creators on YouTube and LinkedIn',
}
const MARKET: Record<string, string> = { US: 'the US and Canada', CA: 'the US and Canada', GB: 'the UK', AU: 'Australia', IN: 'India', SG: 'Singapore' }

/** {creator_types} from the fit category and the brand's country: fixed phrases, never written by a model. */
export function creatorTypes(category: string | null | undefined, country: string | null | undefined): string {
  const base = CREATOR_TYPES[category as FitCategory] ?? 'tech and AI creators on YouTube, X and LinkedIn'
  const c = String(country ?? '').toUpperCase()
  const market = MARKET[c] ?? (EU_ZONES[c] ? 'Europe' : null)
  return market ? `${base}, with audiences in ${market}` : base
}

export type BrandTemplate = 'brand_dm_v1' | 'brand_mkt_v1' | 'brand_part_v1' | 'brand_followup_v1'

/** Decision maker (and unknown roles) 4a, marketing 4b, partnerships 4c (docs/outreach-templates.md). */
export function brandTemplate(roleTag: string | null | undefined): BrandTemplate {
  if (roleTag === 'marketing') {return 'brand_mkt_v1'}
  if (roleTag === 'partnerships') {return 'brand_part_v1'}
  return 'brand_dm_v1'
}

export interface BrandFirstInput {
  company: string
  firstName: string
  roleTag: string | null
  line: string
  creatorTypes: string
  mailbox: SendingMailbox
}

const firstNameOf = (v: string) => v.trim().split(/\s+/)[0]

/** Brand first email, word for word from docs/outreach-templates.md section 4. */
export function renderBrandFirst(i: BrandFirstInput): { template: BrandTemplate; subject: string; body: string } {
  const t = brandTemplate(i.roleTag)
  const sender = (i.mailbox.sender_first_name ?? '').trim()
  const hi = `Hi ${firstNameOf(i.firstName)},`
  const middle: Record<Exclude<BrandTemplate, 'brand_followup_v1'>, { subject: string; lines: string[] }> = {
    brand_dm_v1: {
      subject: `Tech creators for ${i.company}`,
      lines: [
        'I run Infoishai. We match tech and AI brands with creators on YouTube, X, LinkedIn, TikTok and Instagram, and run paid deals for you from shortlist to payment.',
        `For ${i.company}, the best fit looks like ${i.creatorTypes}.`,
        'Want a free shortlist of 3 to 5 creators, with their rates, the median views the creator shared and audience countries? Reply "yes" and I\'ll put it together for you.',
      ],
    },
    brand_mkt_v1: {
      subject: `Creator shortlist for ${i.company}`,
      lines: [
        `I'm ${sender} from Infoishai. We find tech creators for brands like ${i.company} and handle the deal: outreach, rates, brief checks and payment to the creator.`,
        `For ${i.company}, I'd start with ${i.creatorTypes}.`,
        "I'd like to send you a free shortlist of 3 to 5 creators, with rates, the median views the creator shared and audience countries. Want me to put one together?",
      ],
    },
    brand_part_v1: {
      subject: `More tech creators for ${i.company}`,
      lines: [
        `I'm ${sender} from Infoishai. We work with tech and AI creators on YouTube, X, LinkedIn, TikTok and Instagram, and we collect their rates and audience countries up front.`,
        `If you're adding creators for ${i.company}, ${i.creatorTypes} look like a good fit.`,
        'Happy to send a free shortlist of 3 to 5, with rates and audience data in one sheet. Want one?',
      ],
    },
  }
  const m = middle[t as Exclude<BrandTemplate, 'brand_followup_v1'>]
  const body = [hi, i.line, ...m.lines, closingBlock(i.mailbox)].join('\n\n')
  return { template: t, subject: m.subject, body }
}

/** Brand follow-up 1 (section 5), same thread. The fresh line is left out: no new fact is stored for it. */
export function renderBrandFollowUp(i: { company: string; firstName: string; firstSubject: string; mailbox: SendingMailbox }): { template: BrandTemplate; subject: string; body: string } {
  const subject = /^re:/i.test(i.firstSubject) ? i.firstSubject : `Re: ${i.firstSubject}`
  const body = [
    `Hi ${firstNameOf(i.firstName)},`,
    `The offer stands: a free shortlist of 3 to 5 tech creators for ${i.company}, with rates and audience countries. Reply "yes" and I'll send it.`,
    closingBlock(i.mailbox),
  ].join('\n\n')
  return { template: 'brand_followup_v1', subject, body }
}

// ─── Creator first email (C1) ────────────────────────────────────────────────

export type CreatorTemplate = 'creator_first_v1' | 'creator_followup_v1'

/**
 * The creator first line, from the video or post a person noted at the
 * Check queue (extra.noted_video_url / noted_video_title), through a fixed
 * sentence (no model). null = no line, so no send.
 */
export function creatorFirstLine(title: string | null | undefined, videoUrl: string | null | undefined): string | null {
  const t = cleanQuote(String(title ?? ''))
  const url = String(videoUrl ?? '').trim()
  if (!t || !/^https:\/\//i.test(url)) {return null}
  let host = ''
  try {host = new URL(url).hostname.toLowerCase()} catch {return null}
  const what = /(^|\.)(youtube\.com|youtu\.be|tiktok\.com)$/.test(host) ? 'video' : 'post'
  return `I watched your ${what} "${t}".`
}

/** "Founder" reads "founder" mid-sentence; "CEO" stays "CEO". */
const midSentence = (title: string) => (/^[A-Z][a-z]/.test(title) ? title.charAt(0).toLowerCase() + title.slice(1) : title)

export interface CreatorFirstInput {
  channelName: string
  firstName: string
  niche: string
  line: string
  mailbox: SendingMailbox
}

/**
 * Creator first email, word for word from docs/outreach-templates.md
 * section 1, with CREATOR_FEE_LINE as the fee line (the one version the
 * sender uses for every creator email).
 */
export function renderCreatorFirst(i: CreatorFirstInput): { template: CreatorTemplate; subject: string; body: string } {
  const sender = (i.mailbox.sender_first_name ?? '').trim()
  const title = midSentence((i.mailbox.sender_title ?? '').trim())
  const body = [
    `Hi ${firstNameOf(i.firstName)},`,
    i.line,
    `I'm ${sender}, ${title} of Infoishai. We connect tech and AI brands with creators for paid deals on YouTube, X, LinkedIn, TikTok and Instagram.`,
    "We're building creator shortlists for tech and AI brands. To include you, please send:\n- Your rates or packages, per platform and format\n- Your top 3 audience countries",
    CREATOR_FEE_LINE,
    closingBlock(i.mailbox),
  ].join('\n\n')
  return { template: 'creator_first_v1', subject: `Paid collabs for ${i.channelName.trim()} (${i.niche.trim()} brands)`, body }
}

/**
 * The creator follow-up's fresh line (template C2 `{fresh_line}`). Edit the
 * wording here. open_request: an open creator request lists the creator's
 * niche; it names the niche only, never the brand. default: every other
 * follow-up.
 */
export const CREATOR_FRESH_LINES = {
  open_request: 'Brands on Infoishai are looking for creators in {niche} right now.',
  default: "We're building creator shortlists for AI and SaaS brands this month.",
} as const

export function creatorFreshLine(niche: string | null | undefined, openRequest: boolean): string {
  const n = String(niche ?? '').trim()
  return openRequest && n ? CREATOR_FRESH_LINES.open_request.replace('{niche}', n) : CREATOR_FRESH_LINES.default
}

/** Creator follow-up 1 (section 2), same thread, with the fresh line and CREATOR_FEE_LINE. */
export function renderCreatorFollowUp(i: { firstName: string; firstSubject: string; freshLine: string; mailbox: SendingMailbox }): { template: CreatorTemplate; subject: string; body: string } {
  const subject = /^re:/i.test(i.firstSubject) ? i.firstSubject : `Re: ${i.firstSubject}`
  const body = [
    `Hi ${firstNameOf(i.firstName)},`,
    i.freshLine,
    'If paid deals with tech and AI brands interest you, reply with your rates or packages and your top 3 audience countries.',
    CREATOR_FEE_LINE,
    closingBlock(i.mailbox),
  ].join('\n\n')
  return { template: 'creator_followup_v1', subject, body }
}

/**
 * Checks an email before it is drafted and again when a person edits it on
 * Approvals. Cold first emails and follow-ups only (replies in a thread are
 * Agent 5's and need neither line): the STOP line and the company line are
 * there, no em / en dashes, no hype words (HYPE_WORDS; everyday words such as
 * "can" or "just" are never refused), links only to infoishai.com, no
 * "no platform fees" / escrow, no placeholders left.
 */
export function emailProblems(subject: string, body: string): string[] {
  const out: string[] = []
  if (!subject.trim()) {out.push('The subject is empty.')}
  if (subject.length > 200) {out.push('The subject is over 200 characters.')}
  if (!body.includes(STOP_LINE)) {out.push('The STOP line is missing.')}
  if (!body.includes(COMPANY_LINE)) {out.push('The company line is missing.')}
  if (/[\u2013\u2014]/.test(subject + body)) {out.push('No em or en dashes.')}
  if (/\{[a-z_]+\}/i.test(subject + body)) {out.push('A placeholder is left in the email.')}
  const links = (subject + ' ' + body).match(/https?:\/\/[^\s)]+/gi) ?? []
  if (links.some((l) => !/^https:\/\/(www\.)?infoishai\.com(\/|$)/i.test(l))) {out.push('Links only to https://infoishai.com.')}
  if (/\bescrow\b/i.test(body) || /\bno platform fees?\b/i.test(body)) {out.push('Never "escrow" or "no platform fees".')}
  const hype = bannedFound(`${subject}\n${body}`, HYPE_WORDS)
  if (hype.length) {out.push(`Hype words: ${hype.join(', ')}.`)}
  if (body.length > 8000) {out.push('The email is over 8,000 characters.')}
  return out
}

/** The pause reasons people see. */
export function pauseLabel(reason: string | null | undefined): string {
  if (reason === 'bounce_gate') {return 'Paused by the bounce gate (3+ bounces and over 5% of the last 50 sends)'}
  if (reason === 'complaint') {return 'Paused: a spam complaint was recorded'}
  if (reason === 'manual') {return 'Paused by a super admin'}
  return reason ? `Paused (${reason})` : 'Paused'
}

// ─── Who an email goes to ────────────────────────────────────────────────────

/**
 * The personal-domain block (gmail and the like) is for brand contacts only.
 * A creator's email on a personal domain is fine when it was found on the
 * creator's own public website, About page, link page or a business line on
 * their own site, and the lead records where: extra.email_found_on (one of
 * these) and extra.email_found_url (the https page). Never from YouTube API
 * data. own_website / link_page / own_site_business_line are the values
 * Cuto's discovery playbook uses (schema 30); about_page / website the step 3
 * ones. Mirrored by outreach_send_blocker() and outreach_send_creator_queue().
 */
export const CREATOR_EMAIL_SOURCES = ['own_website', 'link_page', 'own_site_business_line', 'about_page', 'website'] as const
export type CreatorEmailSource = (typeof CREATOR_EMAIL_SOURCES)[number]
export const CREATOR_EMAIL_SOURCE_LABELS: Record<CreatorEmailSource, string> = {
  own_website: 'Own website', link_page: 'Link page', own_site_business_line: 'Business line on own site',
  about_page: 'About page', website: 'Own website',
}

/** Why a brand contact's email can't get an outreach email, or null. */
export function brandEmailProblem(email: string): string | null {
  return isPersonalEmailDomain(email) ? 'personal_email' : null
}

/** Why a creator's email can't get an outreach email, or null. Mirrors outreach_send_blocker(). */
export function creatorEmailProblem(email: string, extra: Record<string, unknown> | null | undefined): string | null {
  if (!isPersonalEmailDomain(email)) {return null}
  const on = String(extra?.email_found_on ?? '')
  const url = String(extra?.email_found_url ?? '')
  const known = (CREATOR_EMAIL_SOURCES as readonly string[]).includes(on)
  return known && /^https:\/\/[^\s/]+\.[^\s]+/i.test(url) ? null : 'personal_email_no_source'
}

export const SEND_SKIP_LABELS: Record<string, string> = {
  mode_off: 'sending is off for the stream', away: 'away mode holds first emails', window: 'outside the send window',
  spacing: 'one email per mailbox every 3 minutes', cancelled: 'cancelled (stopped company, DNC or similar)',
  lead_busy: 'a decision or another email is pending for the lead', not_due: 'the follow-up is not due',
  company_wait: 'next person at the company waits (7 days after the follow-up, 2 people in 30 days)',
  mailbox_off: 'the mailbox is off or paused', mailbox_paused: 'the mailbox bounce gate tripped',
  mailbox_cap: "the mailbox's daily cap is used", mailbox_limit: "the mailbox's rolling limit is used",
}

export const QUEUE_WAIT_LABELS: Record<string, string> = {
  no_line: 'No signal for a first line yet (the homepage fit check adds one)',
  needs_name_check: 'Needs name check: an Apollo brand with no name read from its homepage yet (set the name for emails)',
  not_fit: 'Not a fit (homepage check)',
  no_first_name: 'The contact has no first name',
  no_video: 'No video noted at the check (the creator first line needs one)',
  no_niche: 'The creator has no niche',
  no_name: 'The creator has no channel name',
  template_problem: 'The email breaks the writing rules (often the quoted video title): change it on the lead',
  no_mx: 'The email domain has no MX record',
  no_mailbox: 'No sending mailbox with room',
}

// ─── The gate before the first send ──────────────────────────────────────────

export interface GateSign { by: string; at: string }
export interface GateSetting { privacy_approved?: GateSign | null; opt_out_confirmed?: GateSign | null }
export const GATE_MANUAL_ITEMS = ['privacy_approved', 'opt_out_confirmed'] as const
export type GateManualItem = (typeof GATE_MANUAL_ITEMS)[number]
export interface GateItem { key: string; label: string; ok: boolean; detail: string | null }

export function parseGate(v: unknown): GateSetting {
  const o = v && typeof v === 'object' ? (v as Record<string, unknown>) : {}
  const sign = (x: unknown): GateSign | null => {
    const r = x && typeof x === 'object' ? (x as Record<string, unknown>) : null
    return r && typeof r.by === 'string' && typeof r.at === 'string' ? { by: r.by, at: r.at } : null
  }
  return { privacy_approved: sign(o.privacy_approved), opt_out_confirmed: sign(o.opt_out_confirmed) }
}

/**
 * The checklist before any email goes: privacy wording approved and opt-out
 * handling confirmed (a super admin ticks both), every sending mailbox has
 * its name, title and signature (the STOP line and company line are in
 * every template), DNC and fingerprint checks at claim (outreach_send_blocker(),
 * there from schema 29).
 */
export function sendGate(g: GateSetting, sendingMailboxes: SendingMailbox[], schemaOk: boolean): { ok: boolean; items: GateItem[] } {
  const missing = sendingMailboxes.map((m) => ({ m, miss: mailboxIdentityMissing(m) })).filter((x) => x.miss.length > 0)
  const items: GateItem[] = [
    { key: 'privacy_approved', label: 'Privacy policy wording on how we contact people approved', ok: Boolean(g.privacy_approved), detail: g.privacy_approved ? `Approved ${g.privacy_approved.at.slice(0, 10)}` : null },
    { key: 'opt_out_confirmed', label: 'Opt-out handling checked live (a STOP reply reaches Approvals and the DNC list)', ok: Boolean(g.opt_out_confirmed), detail: g.opt_out_confirmed ? `Confirmed ${g.opt_out_confirmed.at.slice(0, 10)}` : null },
    {
      key: 'signatures', label: 'Every sending mailbox has a name, title and signature (company address and STOP line are in every template)',
      ok: sendingMailboxes.length > 0 && missing.length === 0,
      detail: sendingMailboxes.length === 0 ? 'No mailbox is turned on for sending.' : missing.length ? missing.map((x) => `${x.m.address}: ${x.miss.join(', ')}`).join('; ') : null,
    },
    { key: 'claim_checks', label: 'DNC and fingerprint checks run at every claim', ok: schemaOk, detail: schemaOk ? null : 'Run supabase/outreach_sending_migration.sql.' },
  ]
  return { ok: items.every((i) => i.ok), items }
}

// ─── Mailboxes ───────────────────────────────────────────────────────────────

export interface SendMailboxRow extends SendingMailbox {
  is_active: boolean
  send_enabled: boolean
  send_paused_at: string | null
  send_cap_brands: number
  send_cap_creators: number
  send_warmup_started_on: string | null
  send_warmup_held_days: number
  dns_check: { ok?: boolean } | null
}

/** Why a mailbox can't be turned on for sending (empty = it can). */
export function mailboxEnableProblems(m: SendMailboxRow): string[] {
  const out: string[] = []
  const p = mailboxSendProblem(m.address)
  if (p) {out.push(p)}
  if (!m.is_active) {out.push('The mailbox is not active.')}
  if (!m.dns_check?.ok) {out.push('Run the DNS check first: MX, SPF, DKIM and DMARC must all pass.')}
  const miss = mailboxIdentityMissing(m)
  if (miss.length) {out.push(`Add the ${miss.join(', ')}.`)}
  return out
}

export const isSendingMailbox = (m: SendMailboxRow): boolean => m.is_active && m.send_enabled && !m.send_paused_at

export function mailboxCapToday(m: SendMailboxRow, stream: SendStream, today: string): number {
  return mailboxSendCap(m.send_warmup_started_on, m.send_warmup_held_days, stream === 'brand' ? m.send_cap_brands : m.send_cap_creators, stream, today)
}

/** Today's capacity: the sum of every sending mailbox's cap per stream. */
export function sendCapacity(mailboxes: SendMailboxRow[], today: string): { brand: number; creator: number; total: number } {
  const live = mailboxes.filter(isSendingMailbox)
  const brand = live.reduce((n, m) => n + mailboxCapToday(m, 'brand', today), 0)
  const creator = live.reduce((n, m) => n + mailboxCapToday(m, 'creator', today), 0)
  return { brand, creator, total: brand + creator }
}

/**
 * The mailbox for a new company: the one with the most room (today's cap
 * less what it sent today and what waits for it), ties by address. null =
 * no mailbox has room. `load` counts per mailbox id; the pick adds one.
 */
export function pickMailbox(mailboxes: SendMailboxRow[], stream: SendStream, today: string, load: Map<string, number>): SendMailboxRow | null {
  let best: SendMailboxRow | null = null
  let bestRoom = 0
  for (const m of [...mailboxes].sort((a, b) => a.address.localeCompare(b.address))) {
    if (!isSendingMailbox(m)) {continue}
    const room = mailboxCapToday(m, stream, today) - (load.get(m.id) ?? 0)
    if (room > bestRoom) {best = m; bestRoom = room}
  }
  if (best) {load.set(best.id, (load.get(best.id) ?? 0) + 1)}
  return best
}
