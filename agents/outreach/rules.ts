import { AGENT_RATE_FORMATS, mergeAudienceCountries } from '../../src/lib/outreach/database.ts'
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
    out.audience_countries = mergeAudienceCountries(out.audience_countries, ex.audience_countries) ?? out.audience_countries
    out.audience_languages = [...new Set([...out.audience_languages, ...ex.audience_languages])]
    out.past_collabs = [...new Set([...out.past_collabs, ...ex.past_collabs])]
    out.conditions = [out.conditions, ex.conditions].filter(Boolean).join(' ') || null
    out.accounts_offered = [...new Set([...out.accounts_offered, ...ex.accounts_offered].map((a) => a.trim()))]
    out.persona_name = out.persona_name || ex.persona_name
    out.persona_reason = out.persona_reason ?? ex.persona_reason
    out.unread_links = [...new Set([...out.unread_links, ...ex.unread_links])]
    if (ex.manager.is_manager) {out.manager = ex.manager}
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
}

// The database_update payload: only what is new against the Database entry.
// Returns null when nothing is new.
export function dbPayload(ex: Extracted, current: DbEntry, persona: boolean, today: string): { fields: Record<string, unknown>; rates: RateRow[]; quality_flags?: string[] } | null {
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
  if (Object.keys(fields).length === 0 && rates.length === 0 && flags.length === 0) {return null}
  return { fields, rates, ...(flags.length ? { quality_flags: flags } : {}) }
}

// ─── Writing check ───────────────────────────────────────────────────────────

export const FEE_LINE = 'Free to join. A 10% fee applies only on paid deals we bring you.'
const FEE_RE = /10\s*%|free to join|joining is free/i

// "Banned words: a, b, c." from docs/playbook.md.
export function bannedWords(playbook: string): string[] {
  const line = playbook.split('\n').find((l) => /^\s*-?\s*banned words:/i.test(l))
  if (!line) {return []}
  return line.replace(/^\s*-?\s*banned words:\s*/i, '').replace(/\.\s*$/, '')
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
}

// Any first-person future is a commitment ("I'll come back to you", "we will
// reach out", "I will note it on your profile"): a draft says what is true
// now, and anything to promise goes to Faizan as needs_faizan.
const PROMISE_RES = [
  /\b(?:we|i)(?:['’]ll| will| shall| am going to| are going to|['’]m going to|['’]re going to)\b/i,
  /\bguarantee/i,
  /\byou(?:['’]re| are) (?:booked|confirmed|selected)\b/i,
]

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
    const withoutLine = body.split(FEE_LINE).join('')
    if (o.feeSaid && FEE_RE.test(body)) {problems.push('repeats the fee line (our earlier email has it)')}
    if (!o.feeSaid && FEE_RE.test(withoutLine)) {problems.push(`fee in other words (use exactly: "${FEE_LINE}")`)}
  }
  if (!o.askedPayment && /\b(wise|payoneer|paypal|bank transfer|business days|paid within|payout)\b/i.test(body)) {problems.push('mentions payment method or timing (they did not ask)')}
  if (!o.askedBudget && /\bbudgets?\b/i.test(body)) {problems.push('mentions a budget (they did not ask)')}
  for (const re of PROMISE_RES) {
    const m = body.match(re)
    if (m) {problems.push(`promise: "${m[0]}"`); break}
  }
  return problems
}

// ─── Signature ───────────────────────────────────────────────────────────────

const SIGN_OFF_RE = /^(best|best regards|kind regards|warm regards|regards|thanks|thank you|thanks again|many thanks|cheers)[,!.]?$/i
const SIGNATURE_LINE_RE = /^(faizan|farhan)(\s+islam)?[,.]?(\s*(co-?)?founder.*)?$|^(co-?)?founder,?\s+infoishai\.?$|^infoishai( ltd\b.*)?$|office 2431|dunstall hill|wv6 0sr/i

// Removes any signature the model wrote, keeps or adds a sign-off line,
// optionally puts the fee line before it, then adds the mailbox signature.
export function finishDraft(body: string, signature: string, companyLine: string, feeLine: boolean): string {
  const lines = body.replace(/\r/g, '').split('\n').filter((l) => !SIGNATURE_LINE_RE.test(l.trim()))
  while (lines.length && lines[lines.length - 1].trim() === '') {lines.pop()}
  let signOff = 'Best,'
  if (lines.length && SIGN_OFF_RE.test(lines[lines.length - 1].trim())) {
    signOff = (lines.pop() as string).trim()
    while (lines.length && lines[lines.length - 1].trim() === '') {lines.pop()}
  }
  let text = lines.join('\n')
  if (feeLine && !text.includes(FEE_LINE)) {text = `${text}\n\n${FEE_LINE}`}
  return `${text}\n\n${signOff}\n${signature}\n${companyLine}`
}

// The body without the signature block finishDraft() adds (for checks).
export function stripSignature(body: string): string {
  return body.replace(/\r/g, '').split('\n').filter((l) => !SIGNATURE_LINE_RE.test(l.trim())).join('\n').trim()
}
