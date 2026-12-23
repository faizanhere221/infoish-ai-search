// The only email sending in the agent system: Agent 7's briefing and
// alerts, to Faizan only. There is no way to name another recipient: the
// address comes from BRIEFING_RECIPIENT alone, the send call takes no "to",
// and there is no Cc, Bcc or Reply-To. Outreach email is not sent anywhere (Phase 1).
//
// Sent through the Resend HTTPS API (port 443): Railway Hobby blocks outbound
// SMTP. Every send has a timeout, so a stuck request fails the run fast.

const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}$/

export const RESEND_API_URL = 'https://api.resend.com/emails'
export const SEND_TIMEOUT_MS = 15_000
const FROM_NAME = 'Infoishai agents'

export type RecipientCheck = { ok: true; address: string } | { ok: false; error: string }

// Exactly one valid address, and not one of our own mailboxes or domains.
export function checkRecipient(raw: string | undefined, ownDomains: readonly string[], ownAddresses: readonly string[] = []): RecipientCheck {
  const v = (raw ?? '').trim()
  if (!v) {return { ok: false, error: 'BRIEFING_RECIPIENT is not set in agents/.env.local' }}
  if (/[,;<>\s"']/.test(v)) {return { ok: false, error: 'BRIEFING_RECIPIENT must be exactly one plain address (no lists, names or spaces)' }}
  if (!EMAIL_RE.test(v) || v.length > 254) {return { ok: false, error: 'BRIEFING_RECIPIENT is not a valid email address' }}
  const address = v.toLowerCase()
  const domain = address.slice(address.lastIndexOf('@') + 1)
  if (ownDomains.map((d) => d.toLowerCase()).includes(domain) || ownAddresses.map((a) => a.toLowerCase()).includes(address)) {
    return { ok: false, error: 'BRIEFING_RECIPIENT is one of our own mailboxes; use your personal inbox' }
  }
  return { ok: true, address }
}

// Header-safe subject: one line, no control characters.
export function cleanSubject(s: string): string {
  return s.replace(/[\r\n\t\u0000-\u001f\u007f]+/g, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, 200)
}

// The whole request body: exactly these four keys, one recipient.
export function resendBody(from: string, recipient: string, subject: string, text: string) {
  return { from: `${FROM_NAME} <${from}>`, to: [recipient], subject: cleanSubject(subject), text }
}

export interface OwnerMailerOptions {
  from: string
  apiKey: string
  recipient: string // already checked with checkRecipient()
  timeoutMs?: number
  fetchImpl?: typeof fetch // tests only
}

export interface OwnerMailer {
  readonly recipient: string
  readonly from: string
  sendToOwner(subject: string, text: string): Promise<{ messageId: string }>
  close(): void
}

export function createOwnerMailer(o: OwnerMailerOptions): OwnerMailer {
  const timeoutMs = o.timeoutMs ?? SEND_TIMEOUT_MS
  const doFetch = o.fetchImpl ?? fetch
  return {
    recipient: o.recipient,
    from: o.from,
    async sendToOwner(subject: string, text: string) {
      // A normal (ref'd) timer, cleared after the send: it always fires, even when
      // nothing else keeps the process alive.
      const ctrl = new AbortController()
      const timer = setTimeout(() => ctrl.abort(), timeoutMs)
      const signal = ctrl.signal
      let res: Response
      let body: unknown
      try {
        res = await doFetch(RESEND_API_URL, {
          method: 'POST',
          headers: { Authorization: `Bearer ${o.apiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(resendBody(o.from, o.recipient, subject, text)),
          signal,
        })
        body = await res.json().catch(() => null)
      } catch (err) {
        if (signal.aborted) {throw new Error(`Email send timed out after ${Math.round(timeoutMs / 1000)} s (Resend)`)}
        throw new Error(`Email send failed (Resend): ${err instanceof Error ? err.message : String(err)}`)
      } finally {
        clearTimeout(timer)
      }
      if (!res.ok) {
        const msg = body && typeof body === 'object' && 'message' in body ? String((body as { message: unknown }).message) : ''
        throw new Error(`Email send refused by Resend (HTTP ${res.status})${msg ? `: ${msg.slice(0, 300)}` : ''}`)
      }
      const id = body && typeof body === 'object' && 'id' in body ? String((body as { id: unknown }).id) : ''
      if (!id) {throw new Error('Resend answered without a message id')}
      return { messageId: id }
    },
    close() {},
  }
}
