// The PC sender's pure rules: no network, no model, no email. Tested by
// npm run sender:check. Every send rule (who, what, when, how many) lives in
// the app (outreach_send_claim()); these only decide how to report what
// happened and what a homepage says about itself.

import { decodeEntities } from '../seo/rules.ts'

export type SendOutcome = 'sent' | 'retry' | 'failed' | 'rejected' | 'unknown'

export interface SmtpErrorLike {
  code?: string
  responseCode?: number
  command?: string
  message?: string
}

/**
 * What a send error means for the report. stage = where it failed: 'verify'
 * (connect, TLS, login, before any message) or 'send'.
 * - verify: nothing was sent, try again later (a wrong password too).
 * - The server answered with a code: 5xx at RCPT TO = the recipient was
 *   refused (a hard bounce); other 5xx = failed; 4xx = try again later.
 * - No answer before the message: try again later.
 * - No answer while sending: we can't know whether it went (unknown, never resent).
 */
export function classifySmtpError(e: SmtpErrorLike, stage: 'verify' | 'send'): SendOutcome {
  // Before any message (connect, TLS, a wrong password): nothing went, so it waits for the next run (3 tries).
  if (stage === 'verify') {return 'retry'}
  const rc = typeof e.responseCode === 'number' ? e.responseCode : null
  if (rc !== null && rc >= 500) {return e.command === 'RCPT TO' ? 'rejected' : 'failed'}
  if (rc !== null && rc >= 400) {return 'retry'}
  // Refused by nodemailer itself before talking to the server.
  if (e.command === 'API' && (e.code === 'EENVELOPE' || e.code === 'EMESSAGE')) {return 'failed'}
  return 'unknown'
}

/** SMTP_PASSWORD_<ADDRESS>, the same shape as IMAP_PASSWORD_<ADDRESS>. */
export function smtpPasswordVar(address: string): string {
  return `SMTP_PASSWORD_${address.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`
}

/** The From display name: the signature's first part ("Faizan Islam, Founder, Infoishai" -> "Faizan Islam"). */
export function displayName(signature: string | null | undefined, address: string): string {
  // The signature's first line, up to a comma ("Faizan Islam" from "Faizan Islam\nFounder, Infoishai").
  const first = String(signature ?? '').trim().split(/[\r\n,]/)[0].replace(/["<>]/g, '').trim()
  return first || address.split('@')[0]
}

/** Our own Message-ID, on the mailbox's domain, so replies thread back to this send. */
export function makeMessageId(sendId: string, address: string, rand: string): string {
  const domain = address.split('@')[1] ?? 'localhost'
  return `<${sendId.replace(/[^A-Za-z0-9-]/g, '').slice(0, 40)}.${rand}@${domain}>`
}

/** List-Unsubscribe: a reply with STOP to the same mailbox (the STOP line in the email says the same). */
export function listUnsubscribe(address: string): string {
  return `<mailto:${address}?subject=STOP>`
}

// ─── Journal (crash safety) ──────────────────────────────────────────────────

export interface JournalEntry {
  id: string
  claim_token: string
  stage: 'claimed' | 'sent' | 'done' // claimed: SMTP not finished; sent: SMTP accepted, not reported; done: reported
  outcome?: SendOutcome
  message_id?: string | null
  smtp_response?: string | null
  error?: string | null
  at: string
}

/**
 * What to report for entries a crashed run left behind: one SMTP accepted
 * = sent; one claimed with no SMTP result = unknown (it may have gone; a
 * person checks the Sent folder). Done entries need nothing.
 */
export function recoverActions(entries: JournalEntry[]): { id: string; claim_token: string; outcome: SendOutcome; message_id: string | null; smtp_response: string | null; error: string | null }[] {
  return entries.filter((e) => e.stage !== 'done').map((e) => e.stage === 'sent'
    ? { id: e.id, claim_token: e.claim_token, outcome: e.outcome ?? 'sent', message_id: e.message_id ?? null, smtp_response: e.smtp_response ?? null, error: e.error ?? null }
    : { id: e.id, claim_token: e.claim_token, outcome: 'unknown', message_id: null, smtp_response: null, error: 'the runner stopped before the SMTP result' })
}

/** Done entries older than 7 days go. */
export function pruneJournal(entries: JournalEntry[], now: Date): JournalEntry[] {
  return entries.filter((e) => e.stage !== 'done' || now.getTime() - Date.parse(e.at) < 7 * 86_400_000)
}

// ─── Homepage facts (the fit check) ──────────────────────────────────────────

export interface PageFacts {
  title: string | null
  /** og:site_name as written: the server picks the brand's name from it or the title (siteNameFrom()). */
  og_site_name: string | null
  meta_description: string | null
  og_description: string | null
  h1: string | null
  text: string // visible text, first 2,000 characters, for the category only
}

const clean = (s: string | null | undefined) => {
  const t = decodeEntities(String(s ?? '')).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()
  return t || null
}

function metaContent(html: string, attr: 'name' | 'property', value: string): string | null {
  const re = new RegExp(`<meta\\b[^>]*\\b${attr}\\s*=\\s*["']${value}["'][^>]*>`, 'i')
  const tag = re.exec(html)?.[0]
  if (!tag) {return null}
  return clean(/\bcontent\s*=\s*"([^"]*)"/i.exec(tag)?.[1] ?? /\bcontent\s*=\s*'([^']*)'/i.exec(tag)?.[1] ?? null)
}

export function pageFacts(html: string): PageFacts {
  const body = html.replace(/<script\b[\s\S]*?<\/script>/gi, ' ').replace(/<style\b[\s\S]*?<\/style>/gi, ' ').replace(/<noscript\b[\s\S]*?<\/noscript>/gi, ' ')
  return {
    title: clean(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]),
    og_site_name: metaContent(html, 'property', 'og:site_name'),
    meta_description: metaContent(html, 'name', 'description'),
    og_description: metaContent(html, 'property', 'og:description'),
    h1: clean(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(body)?.[1]),
    text: (clean(body.replace(/<head\b[\s\S]*?<\/head>/i, ' ')) ?? '').slice(0, 2000),
  }
}

export type LineSource = 'meta_description' | 'og_description' | 'h1' | 'title'

/**
 * The product line: the page's own words, never a model's. The meta
 * description first, then og:description, the h1, the title; 20 to 300
 * characters, one that names more than the company.
 */
export function productLine(f: PageFacts, company: string | null): { text: string; source: LineSource } | null {
  const name = String(company ?? '').trim().toLowerCase()
  const order: [LineSource, string | null][] = [['meta_description', f.meta_description], ['og_description', f.og_description], ['h1', f.h1], ['title', f.title]]
  for (const [source, v] of order) {
    const t = (v ?? '').trim()
    if (t.length < 20) {continue}
    if (name && t.toLowerCase().replace(/[^a-z0-9]/g, '') === name.replace(/[^a-z0-9]/g, '')) {continue}
    return { text: t.length > 300 ? t.slice(0, 300).replace(/\s+\S*$/, '') : t, source }
  }
  return null
}

/** Only https pages on the brand's own host (or www.) are read; a redirect elsewhere is not followed. */
export function sameSite(from: string, to: string): boolean {
  try {
    const a = new URL(from).hostname.replace(/^www\./, '')
    const b = new URL(to)
    return b.protocol === 'https:' && b.hostname.replace(/^www\./, '') === a
  } catch {
    return false
  }
}
