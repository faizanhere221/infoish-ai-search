import { AGENT_RATE_FORMATS, mergeAudienceCountries } from '../../src/lib/outreach/database.ts'
import { vettingPrefill } from '../../src/lib/outreach/vetting.ts'
import type { Extracted, RateFormatCode } from './schemas.ts'

// Pure rules for Agent 5 drafts and Database updates. No I/O.

// ─── Rates ───────────────────────────────────────────────────────────────────

export interface RateRow {
  platform: string
  format: string
  price: number
  currency: string
  quoted_at: string
  usage_rights?: boolean
  usage_note?: string
}

// A Reel is ig_reel every time, whatever the model picked.
export function normaliseFormat(code: RateFormatCode, label: string, note: string | null): RateFormatCode {
  if (/\breels?\b/i.test(`${label} ${note ?? ''}`)) {return 'ig_reel'}
  return code
}

export function rateRows(ex: Extracted, today: string): RateRow[] {
  const out: RateRow[] = []
  const seen = new Set<string>()
  for (const r of ex.rates) {
    if (!(r.price > 0)) {continue}
    const code = normaliseFormat(r.format, r.label, r.usage_note)
    const { platform, format } = AGENT_RATE_FORMATS[code]
    const key = `${platform}|${format}|${r.price}|${r.currency}`
    if (seen.has(key)) {continue}
    seen.add(key)
    const label = r.label.trim()
    const note = [label && label.toLowerCase() !== code.replace('_', ' ') ? label : '', r.usage_note ?? ''].filter(Boolean).join('. ')
    out.push({
      platform, format, price: r.price, currency: r.currency, quoted_at: today,
      ...(r.usage_rights !== null ? { usage_rights: r.usage_rights } : {}),
      ...(note ? { usage_note: note.slice(0, 255) } : {}),
    })
  }
  return out.slice(0, 30)
}

// ─── Merging several messages from one creator ───────────────────────────────

// Later messages win for single values; lists are joined; country lists
// keep the most specific data (never "US, UK, Europe" over percentages).
export function mergeExtracted(list: Extracted[]): Extracted | null {
  if (list.length === 0) {return null}
  const out: Extracted = structuredClone(list[0])
  for (const ex of list.slice(1)) {
    out.rates = [...out.rates, ...ex.rates]
    out.other_rates = [...new Set([...out.other_rates, ...ex.other_rates])]
    out.availability = ex.availability ?? out.availability
    out.next_available_date = ex.next_available_date ?? out.next_available_date
    out.min_lead_days = ex.min_lead_days ?? out.min_lead_days
    out.payment_methods = [...new Set([...out.payment_methods, ...ex.payment_methods])]
    out.upfront_pct = ex.upfront_pct ?? out.upfront_pct
    out.fee_on_top = out.fee_on_top || ex.fee_on_top
    out.audience_countries = mergeAudienceCountries(out.audience_countries, ex.audience_countries) ?? out.audience_countries
    out.audience_languages = [...new Set([...out.audience_languages, ...ex.audience_languages])]
    out.past_collabs = [...new Set([...out.past_collabs, ...ex.past_collabs])]
    out.conditions = [out.conditions, ex.conditions].filter(Boolean).join(' ') || null
    out.accounts_offered = [...new Set([...out.accounts_offered, ...ex.accounts_offered].map((a) => a.trim()))]
    out.persona_name = out.persona_name || ex.persona_name
    out.persona_reason = out.persona_reason ?? ex.persona_reason
    out.unread_links = [...new Set([...out.unread_links, ...ex.unread_links])]
    if (ex.manager.is_manager) {out.manager = ex.manager}
    // The latest analytics shown wins (one check per creator per run).
    if (ex.vetting?.shown) {out.vetting = ex.vetting}
  }
  return out
}

// One person offering several accounts, or a celebrity / fictional name.
export function personaReason(ex: Extracted): string | null {
  if (ex.manager.is_manager) {return null}
  // "@Grow_withAI", "x.com/Grow_withAI" and "https://x.com/grow_withai" are one account.
  const handle = (a: string) => a.toLowerCase().trim()
    .replace(/^https?:\/\//, '').replace(/^(www\.)?(x|twitter|instagram|tiktok|youtube|linkedin)\.com\/(in\/)?/, '')
    .replace(/^@/, '').replace(/\s*\(.*\)\s*$/, '').replace(/[/?#].*$/, '')
  const accounts = new Set(ex.accounts_offered.map(handle).filter(Boolean))
  if (accounts.size >= 2) {return `offers ${accounts.size} accounts (${[...accounts].slice(0, 4).join(', ')})`}
  if (ex.persona_name) {return ex.persona_reason ?? 'the name looks like a celebrity or fictional name'}
  return null
}

export interface DbEntry {
  entry: Record<string, unknown> | null
  rates: { platform: string; format: string; price: number | string; currency: string }[]
  // Vetting checks on file (absent before the vetting migration).
  vetting?: { checked_at: string; period: string; ads_share_pct: number | string }[]
}

// The database_update payload: only what is new against the Database entry.
// Returns null when nothing is new.
export function dbPayload(ex: Extracted, current: DbEntry, persona: boolean, today: string, received: string = today): { fields: Record<string, unknown>; rates: RateRow[]; quality_flags?: string[]; vetting?: Record<string, unknown> } | null {
  const e = current.entry ?? {}
  const fields: Record<string, unknown> = {}
  const list = (k: string) => (Array.isArray(e[k]) ? (e[k] as string[]) : [])
  const addList = (k: string, incoming: string[], max: number) => {
    const have = new Set(list(k).map((v) => v.toLowerCase()))
    const extra = incoming.filter((v) => !have.has(v.toLowerCase()))
    if (extra.length) {fields[k] = incoming.slice(0, max)}
  }
  if (ex.availability && ex.availability !== e.availability) {fields.availability = ex.availability}
  if (ex.next_available_date && /^\d{4}-\d{2}-\d{2}$/.test(ex.next_available_date) && ex.next_available_date !== e.next_available_date) {fields.next_available_date = ex.next_available_date}
  if (ex.min_lead_days !== null && ex.min_lead_days >= 0 && ex.min_lead_days !== e.min_lead_days) {fields.min_lead_days = ex.min_lead_days}
  if (ex.upfront_pct !== null && ex.upfront_pct >= 0 && ex.upfront_pct <= 100 && Number(e.upfront_pct) !== ex.upfront_pct) {fields.upfront_pct = ex.upfront_pct}
  addList('payment_methods', ex.payment_methods, 5)
  const countries = mergeAudienceCountries(list('audience_countries'), ex.audience_countries.slice(0, 20))
  if (countries) {fields.audience_countries = countries}
  addList('audience_languages', ex.audience_languages, 20)
  addList('past_collabs', ex.past_collabs, 30)
  const notes = [ex.conditions ? `Conditions: ${ex.conditions}` : '', ex.other_rates.length ? `Other rates: ${ex.other_rates.join('; ')}` : '']
    .filter(Boolean).join(' ')
  if (notes && !(typeof e.notes === 'string' && e.notes.includes(notes))) {fields.notes = `Agent 5, ${today}: ${notes}`.slice(0, 5000)}

  const have = new Set(current.rates.map((r) => `${r.platform}|${r.format}|${Number(r.price)}|${r.currency}`))
  const rates = rateRows(ex, today).filter((r) => !have.has(`${r.platform}|${r.format}|${r.price}|${r.currency}`))
  const tags = list('tags').map((t) => t.toLowerCase())
  const flags = persona && !tags.includes('persona') ? ['persona'] : []
  // A vetting check from the analytics shown, unless the same one is on file.
  const v = vettingPrefill(ex.vetting, received, today)
  const vetting = v && !(current.vetting ?? []).some((c) => c.checked_at === v.checked_at && c.period === v.period && Number(c.ads_share_pct) === v.ads_share_pct) ? v : null
  if (Object.keys(fields).length === 0 && rates.length === 0 && flags.length === 0 && !vetting) {return null}
  return { fields, rates, ...(flags.length ? { quality_flags: flags } : {}), ...(vetting ? { vetting } : {}) }
}

// ─── Writing check ───────────────────────────────────────────────────────────

// The creator marketplace and fee line (docs/outreach-templates.md, "Shared
// lines"): one version for a creator not on infoishai.com/creators yet, one
// for a creator with a profile there.
export const FEE_LINES = {
  new: 'Joining the Infoishai marketplace is free: create your profile at infoishai.com/creators and brands find and contact you directly. On paid deals we bring you, a 10% fee comes out of your rate.',
  profile: 'You already have a free profile on Infoishai, so brands find and contact you there directly. On paid deals we bring you, a 10% fee comes out of your rate.',
} as const
// The line used before 2026-12-12, still in older threads.
export const OLD_FEE_LINE = 'Free to join. A 10% fee applies only on paid deals we bring you.'
export type FeeLine = (typeof FEE_LINES)[keyof typeof FEE_LINES]

export function feeLineFor(onInfoishai: string | null | undefined): FeeLine {
  return onInfoishai ? FEE_LINES.profile : FEE_LINES.new
}

// ─── Fee on top ──────────────────────────────────────────────────────────────

// A creator who wants our 10% added on top gets no separate fee: their creator
// rate is their net rate / 0.9, rounded up to the next 5, so the usual 10%
// comes out of it. The brand's 10% (minimum $100) is added to that rate.
export const BRAND_FEE_MIN_USD = 100

export function grossUpNetRate(net: number): number {
  // net / 0.9 in whole cents (net * 10 / 9), then up to the next multiple of 5.
  const cents = Math.round(net * 100) * 10 / 9
  return Math.ceil(cents / 500 - 1e-9) * 5
}

const round2 = (n: number) => Math.round(n * 100) / 100

export interface FeeOnTopRate { label: string; currency: string; net: number; rate: number; receive: number; brand_fee: number; brand_pays: number }

export function feeOnTopRates(ex: Extracted): FeeOnTopRate[] {
  if (!ex.fee_on_top) {return []}
  return ex.rates.filter((r) => r.price > 0).slice(0, 30).map((r) => {
    const rate = grossUpNetRate(r.price)
    const brandFee = Math.max(round2(rate * 0.1), r.currency === 'USD' ? BRAND_FEE_MIN_USD : 0)
    return { label: r.label.trim() || AGENT_RATE_FORMATS[r.format].format, currency: r.currency, net: r.price, rate, receive: round2(rate * 0.9), brand_fee: brandFee, brand_pays: round2(rate + brandFee) }
  })
}

// The Database gets the creator rate, with the net rate in the note.
export function applyFeeOnTop(ex: Extracted): Extracted {
  if (!ex.fee_on_top) {return ex}
  return {
    ...ex,
    rates: ex.rates.map((r) => (r.price > 0
      ? { ...r, price: grossUpNetRate(r.price), usage_note: [r.usage_note ?? '', `Net ${money(r.price, r.currency)} asked with our 10% on top; creator rate = net / 0.9, rounded up to the next 5`].filter(Boolean).join('. ') }
      : r)),
  }
}

export function money(n: number, currency: string): string {
  const s = n.toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(n) ? 0 : 2, maximumFractionDigits: 2 })
  return currency === 'USD' ? `$${s}` : `${currency} ${s}`
}

// The line the runner adds to the draft (the model writes nothing about fees).
export const FEE_ON_TOP_PREFIX = 'As you asked, our 10% goes on top of your rate instead of coming out of it.'
export function feeOnTopLine(rs: FeeOnTopRate[]): string | null {
  if (!rs.length) {return null}
  const list = rs.map((r) => `${money(r.rate, r.currency)} for ${r.label} (you receive ${money(r.receive, r.currency)})`)
  return `${FEE_ON_TOP_PREFIX} Your creator rate becomes ${list.join('; ')}.`
}

// For the reviewer: the sum, and what the brand pays.
export function feeOnTopNote(rs: FeeOnTopRate[]): string {
  if (!rs.length) {return ''}
  const parts = rs.map((r) => `${r.label}: net ${money(r.net, r.currency)} / 0.9 = creator rate ${money(r.rate, r.currency)}; brand pays ${money(r.rate, r.currency)} + ${money(r.brand_fee, r.currency)} = ${money(r.brand_pays, r.currency)}`)
  return ` Fee on top (they asked for our 10% on top, no separate fee): ${parts.join('. ')}. The draft states the creator rate and the Database update uses it; check before approving.`
}

// Any version of the fee line, old or new (or the fee in other words).
const FEE_RE = /10\s*%|free to join|joining is free|marketplace is free|free profile on infoishai/i

// The words a reply draft must not use: "Hype words: a, b, c." from
// docs/playbook.md. Everyday words (can, may, just, that...) are style advice
// in replies, never refused. An older playbook with only a "Banned words:"
// line falls back to that line.
export function bannedWords(playbook: string): string[] {
  const lines = playbook.split('\n')
  const line = lines.find((l) => /^\s*-?\s*hype words:/i.test(l)) ?? lines.find((l) => /^\s*-?\s*banned words:/i.test(l))
  if (!line) {return []}
  return line.replace(/^\s*-?\s*(hype|banned) words:\s*/i, '').replace(/\.\s*$/, '')
    .split(',').map((w) => w.trim().toLowerCase()).filter(Boolean)
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export function feeAlreadySaid(ourEarlierText: string): boolean {
  return FEE_RE.test(ourEarlierText)
}

export interface CheckOptions {
  banned: string[]
  feeSaid: boolean
  creator: boolean // creator drafts: no "campaign", fee rules
  openBrief: boolean
  askedPayment: boolean
  askedBudget: boolean
  playbook: string // market claims are allowed only when the playbook makes the same point
}

// Commitments a draft must never make: bookings or selection, dates and
// deadlines, prices / budgets, payments, product or platform changes,
// naming brands. Ordinary follow-ups ("I'll come back to you", "we'll be in
// touch") are fine.
const WILL = String.raw`\b(?:we|i)(?:['’]ll| will| shall| am going to| are going to|['’]m going to|['’]re going to| can)\b`
const MONTHS = 'january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec'
const PROMISE_RULES: { what: string; re: RegExp }[] = [
  { what: 'booking or selection', re: new RegExp(`${WILL}[^.?!\\n]{0,40}\\b(?:book|select|pick|choose|shortlist|hire|put you forward|get you (?:a |the )?(?:deal|booking|spot|slot))`, 'i') },
  { what: 'booking or selection', re: /\byou(?:['’]re| are|['’]ll be| will be) (?:booked|confirmed|selected|shortlisted|chosen|in)\b/i },
  { what: 'guarantee', re: /\bguarantee/i },
  { what: 'date or deadline', re: new RegExp(`${WILL}[^.?!\\n]{0,60}\\b(?:by|before|on|within|next) (?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow|next week|the end of|end of|${MONTHS}|\\d)`, 'i') },
  { what: 'date or deadline', re: new RegExp(`\\b(?:launch(?:es)?|starts?|goes live|kicks? off|runs?)\\b[^.?!\\n]{0,30}\\b(?:on|in|by) (?:${MONTHS}|next week|next month|\\d)`, 'i') },
  { what: 'price or budget', re: new RegExp(`${WILL}[^.?!\\n]{0,40}\\b(?:pay|offer you|match your rate|cover|meet your rate)\\b`, 'i') },
  { what: 'price or budget', re: /\b(?:the |our |their )?(?:budget|rate|fee|price) (?:is|will be|would be|of) (?:about |around )?[$€£]?\d/i },
  { what: 'payment', re: /\byou(?:['’]ll| will) (?:be paid|get paid|receive (?:the |your )?(?:payment|money|fee))/i },
  { what: 'product or platform change', re: new RegExp(`${WILL}[^.?!\\n]{0,20}\\b(?:look (?:at|into) )?(?:add|adding|build|building|change|changing|launch|fix|support)\\b[^.?!\\n]{0,30}\\b(?:option|feature|list|platform|country|countries|field|dropdown|site|app)`, 'i') },
  // Case-sensitive so the capital of a brand name counts; the subject is spelled out.
  { what: 'naming a brand', re: /\b(?:[Ww]e|I)(?:['’]ll| will| can| am going to| are going to)\b[^.?!\n]{0,20}\b(?:introduce|connect|send|pitch) you (?:to|with) (?!the\b|a\b|an\b|our\b|brands?\b)[A-Z][a-zA-Z]/ },
]

// Claims about what brands want, ask for or usually do. Allowed only when
// the playbook makes the same point (the verb and the next words appear in it).
const MARKET_RE = /\b(?:brands?|clients?|sponsors?|advertisers?|companies)\b[^.?!\n]{0,40}?\b(want|wants|look for|looks for|look at|looks at|looking for|ask for|asks for|ask about|often|usually|typically|tend to|prefer|prefers|care|cares|need|needs|expect|expects|judge|judges|value|values|focus on|focuses on)\b([^.?!\n]{0,40})/i

// Problems with a draft body (signature already stripped). Empty = passes.
export function checkDraft(body: string, o: CheckOptions): string[] {
  const problems: string[] = []
  if (/—|\s–\s/.test(body)) {problems.push('em dash')}
  const found = new Set<string>()
  for (const w of o.banned) {
    const re = w.includes(' ') || w.includes('-')
      ? new RegExp(`\\b${escape(w)}\\b`, 'i')
      : new RegExp(`\\b${escape(w)}\\b(?!['’]t)`, 'i')
    if (re.test(body)) {found.add(w)}
  }
  if (found.size) {problems.push(`banned words: ${[...found].join(', ')}`)}
  if (o.creator && !o.openBrief && /\bcampaigns?\b/i.test(body)) {problems.push('mentions a campaign (no open brief is linked)')}
  if (o.creator) {
    // The runner adds the line itself; the model writes no fee text at all.
    const withoutLine = [...Object.values(FEE_LINES), OLD_FEE_LINE].reduce((t, l) => t.split(l).join(''), body)
      .split('\n').filter((l) => !l.trim().startsWith(FEE_ON_TOP_PREFIX)).join('\n')
    if (o.feeSaid && FEE_RE.test(body)) {problems.push('repeats the fee line (our earlier email has it)')}
    if (!o.feeSaid && FEE_RE.test(withoutLine)) {problems.push('writes about the fee (the runner adds the marketplace fee line itself)')}
  }
  if (!o.askedPayment && /\b(wise|payoneer|paypal|bank transfer|business days|paid within|payout)\b/i.test(body)) {problems.push('mentions payment method or timing (they did not ask)')}
  if (!o.askedBudget && /\bbudgets?\b/i.test(body)) {problems.push('mentions a budget (they did not ask)')}
  for (const r of PROMISE_RULES) {
    const m = body.match(r.re)
    if (m) {problems.push(`promise (${r.what}): "${m[0].trim()}"`); break}
  }
  const claim = marketClaim(body, o.playbook)
  if (claim) {problems.push(`market claim not in the playbook: "${claim}"`)}
  return problems
}

// The first sentence claiming what brands want or do that the playbook
// does not back, or null.
export function marketClaim(body: string, playbook: string): string | null {
  const book = playbook.toLowerCase().replace(/\s+/g, ' ')
  for (const sentence of body.split(/(?<=[.?!])\s+|\n+/)) {
    const m = sentence.match(MARKET_RE)
    if (!m) {continue}
    const words = `${m[1]}${m[2]}`.toLowerCase().replace(/[^a-z0-9%' ]+/g, ' ').trim().split(/\s+/).slice(0, 4).join(' ')
    if (words && book.includes(words)) {continue}
    return sentence.trim().slice(0, 160)
  }
  return null
}

// ─── Signature ───────────────────────────────────────────────────────────────

const SIGN_OFF_RE = /^(best|best regards|kind regards|warm regards|regards|thanks|thank you|thanks again|many thanks|cheers)[,!.]?$/i
const SIGNATURE_LINE_RE = /^(faizan|farhan)(\s+islam)?[,.]?(\s*(co-?)?founder.*)?$|^(co-?)?founder,?\s+infoishai\.?$|^infoishai( ltd\b.*)?$|office 2431|dunstall hill|wv6 0sr/i

// Removes any signature the model wrote, keeps or adds a sign-off line,
// optionally puts the fee line before it, then adds the mailbox signature.
export function finishDraft(body: string, signature: string, companyLine: string, feeLine: string | null): string {
  const lines = body.replace(/\r/g, '').split('\n').filter((l) => !SIGNATURE_LINE_RE.test(l.trim()) && !l.trim().startsWith(FEE_ON_TOP_PREFIX))
  while (lines.length && lines[lines.length - 1].trim() === '') {lines.pop()}
  let signOff = 'Best,'
  if (lines.length && SIGN_OFF_RE.test(lines[lines.length - 1].trim())) {
    signOff = (lines.pop() as string).trim()
    while (lines.length && lines[lines.length - 1].trim() === '') {lines.pop()}
  }
  let text = [...Object.values(FEE_LINES), OLD_FEE_LINE].reduce((t, l) => t.split(l).join(''), lines.join('\n')).replace(/\n{3,}/g, '\n\n').trim()
  if (feeLine) {text = `${text}\n\n${feeLine}`}
  return `${text}\n\n${signOff}\n${signature}\n${companyLine}`
}

// The body without the signature block finishDraft() adds (for checks).
export function stripSignature(body: string): string {
  return body.replace(/\r/g, '').split('\n').filter((l) => !SIGNATURE_LINE_RE.test(l.trim())).join('\n').trim()
}

// ─── Who wrote: brand or not ────────────────────────────────────────────────
// The brand path (urgent, "Brand reply", instant alert) comes from the CRM
// lead type, then the sender role the classifier recorded; never from the
// email text alone. A brand found only by the sender's email domain is the
// weakest match: when the sender writes for creators (an agency, a manager,
// an assistant) or is a creator, it is not a brand reply.

export interface RouteInput {
  match: { lead_type: 'creator' | 'brand' | 'partner'; via: string; contact_id: string | null; thread: boolean } | null
  sender_kind: string
  category: string
  manages_other_creators: boolean
}

const WRITES_FOR_CREATORS = (i: RouteInput) =>
  i.sender_kind === 'agency_or_manager' || i.sender_kind === 'creator' || i.category === 'partner_manager' || i.manages_other_creators

/** A brand lead matched by the sender's email domain only (no contact, no thread). */
export function isDomainOnlyBrandMatch(m: RouteInput['match']): boolean {
  return !!m && m.lead_type === 'brand' && !m.thread && !m.contact_id && m.via.startsWith('domain ')
}

/** True when the reply takes the brand path. */
// A creator lead an admin blocked from campaigns (the lead GET sends
// `block` from schema 24). No reply draft, Database update or partner link
// for them; opt-outs, bounces and status changes still go in.
export function isBlockedCreator(lead: object | null | undefined): boolean {
  const block = lead ? (lead as { block?: unknown }).block : undefined
  return typeof block === 'object' && block !== null
}

export function routeAsBrand(i: RouteInput): boolean {
  if (i.match) {
    if (i.match.lead_type !== 'brand') {return false}
    return !(isDomainOnlyBrandMatch(i.match) && WRITES_FOR_CREATORS(i))
  }
  return i.sender_kind === 'brand' && !WRITES_FOR_CREATORS(i)
}

/** A domain-only brand match dropped because the sender writes for creators. */
export function dropDomainBrandMatch(i: RouteInput): boolean {
  return isDomainOnlyBrandMatch(i.match) && WRITES_FOR_CREATORS(i)
}

// ─── Errors on one message ───────────────────────────────────────────────────

/** A short cause for grouping errors in counts and the briefing. */
export function errorCause(message: string): string {
  const m = message.trim()
  if (/compiled grammar is too large/i.test(m)) {return 'grammar too large'}
  // Account problems stop every call, not one message: always retried.
  if (/credit balance|billing|purchase credits/i.test(m)) {return 'API credit used up'}
  if (/^40[13]\b|authentication_error|permission_error|invalid x-api-key/i.test(m)) {return 'API key refused'}
  if (/\b429\b|rate.?limit/i.test(m)) {return 'rate limited'}
  if (/overloaded|^5\d\d\b|internal server error|bad gateway|service unavailable/i.test(m)) {return 'API unavailable'}
  if (/timed? ?out|timeout|ETIMEDOUT/i.test(m)) {return 'timeout'}
  if (/fetch failed|ECONNRESET|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|socket hang up|network/i.test(m)) {return 'network'}
  return `other: ${m.replace(/\s+/g, ' ').slice(0, 80)}`
}

/** Network, rate limits, timeouts, API outages, credit and key problems: retried every run, never counted toward STUCK_AFTER_RUNS. */
export function isTransientCause(cause: string): boolean {
  return ['API credit used up', 'API key refused', 'rate limited', 'API unavailable', 'timeout', 'network'].includes(cause)
}

export const STUCK_AFTER_RUNS = 3
export const ERROR_SAMPLES_MAX = 10

export interface MessageFailure { cause: string; runs: number; first_at: string }

/**
 * One more failed run for a message. The same non-transient cause in
 * STUCK_AFTER_RUNS runs in a row = stuck: a person reads it (an Approvals
 * question) and the mailbox's cursor moves past it. A transient cause keeps
 * the count where it was; a different cause starts again at 1.
 */
export function nextFailure(prev: MessageFailure | undefined, cause: string, now: string): { failure: MessageFailure; stuck: boolean } {
  if (isTransientCause(cause)) {
    const failure = prev ?? { cause, runs: 0, first_at: now }
    return { failure, stuck: false }
  }
  const runs = prev && prev.cause === cause ? prev.runs + 1 : 1
  const failure = { cause, runs, first_at: prev && prev.cause === cause ? prev.first_at : now }
  return { failure, stuck: runs >= STUCK_AFTER_RUNS }
}
